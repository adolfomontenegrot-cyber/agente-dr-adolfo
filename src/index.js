// Servidor: recibe los mensajes de WhatsApp (webhook de Meta) y los pasa al agente.
import { PREFIJO_DR, PREFIJO_AUTO } from './crm.js';
import express from 'express';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { getDb, getContacto, updateContacto, addMensaje, getHistorial, yaProcesado, getCita, updateCita, getAjuste, setAjuste, clavesVinculadas, ordenesAbiertasDe, updateOrden } from './db.js';
import { parsearWebhook, webhookAutentico, marcarLeido, descargarMedia, motivoFallo } from './whatsapp.js';
import { procesarTurnoSeguro } from './agente.js';
import { comandoAdmin } from './admin.js';
import { iniciarProgramador } from './programador.js';
import { actualizarEvento, COLORES, etiquetaFechaHora } from './calendar.js';
import { enviar, avisarAdmin } from './salida.js';
import { motivoBloqueo } from './control.js';
import { negocio } from './negocio.js';
import { confirmarAsistencia as confirmarAsistenciaWeb } from './web.js';
import { citaDeOrdenConfirmada } from './ordenes.js';
import { rutasApi } from './api.js';
import { transcribir, puedeTranscribir } from './transcribir.js';
import * as ig from './instagram.js';

const ESPERA_MS = Number(process.env.ESPERA_MS || 5000); // junta mensajes seguidos antes de responder
const PAUSA_TRAS_HUMANO_H = Number(process.env.PAUSA_TRAS_HUMANO_H || 12);

// ------------------------------------------------------- Cola por paciente
const colas = new Map(); // telefono → { timer, adjuntos: Promise[], corriendo, pendiente }

function encolar(telefono, adjuntoPromesa) {
  let q = colas.get(telefono);
  if (!q) colas.set(telefono, (q = { timer: null, adjuntos: [], corriendo: false, pendiente: false }));
  if (adjuntoPromesa) q.adjuntos.push(adjuntoPromesa);
  clearTimeout(q.timer);
  q.timer = setTimeout(() => correr(telefono), ESPERA_MS);
}

async function correr(telefono) {
  const q = colas.get(telefono);
  if (!q) return;
  q.timer = null;
  if (q.corriendo) {
    q.pendiente = true;
    return;
  }
  q.corriendo = true;
  const promesas = q.adjuntos.splice(0);
  try {
    const adjuntos = (await Promise.allSettled(promesas))
      .filter((r) => r.status === 'fulfilled' && r.value)
      .map((r) => r.value);
    // Solo si la pelota está del lado de Mariana (si la respuesta automática del anuncio ya le preguntó algo, se espera su respuesta)
    const ultimo = getHistorial(telefono, 1).at(-1);
    if (ultimo?.rol === 'user' && botActivo(getContacto(telefono)) && !motivoBloqueo(telefono)) await procesarTurnoSeguro({ telefono, adjuntos });
  } finally {
    q.corriendo = false;
    if (q.pendiente) {
      q.pendiente = false;
      encolar(telefono);
    } else if (!q.adjuntos.length && !q.timer) {
      colas.delete(telefono);
    }
  }
}

function botActivo(c) {
  if (!c.bot_activo) return false;
  if (c.pausado_hasta && new Date(c.pausado_hasta) > new Date()) return false;
  return true;
}

async function textoDeNotaDeVoz(ev) {
  const sinAudio = '[El paciente mandó una nota de voz, que no puedes escuchar]';
  if (!puedeTranscribir() || !(ev.media?.id || ev.media?.url)) return sinAudio;
  try {
    const audio = ev.media.url ? await ig.descargarUrl(ev.media.url) : await descargarMedia(ev.media.id);
    const t = audio && (await transcribir({ base64: audio.base64, mime: ev.media.mime || audio.mime }));
    return t ? `[Nota de voz, transcrita] ${t}` : sinAudio;
  } catch (e) {
    console.error('No se pudo transcribir la nota de voz', e.message);
    return sinAudio;
  }
}

async function avisarBloqueado(tel, motivo, texto) {
  // En modo prueba los DMs de Instagram los sigue atendiendo Zolutium: no se avisa cada uno
  if (motivo === 'modo prueba' && ig.esInstagram(tel)) return;
  const clave = `aviso_bloqueo:${tel}`;
  const ultimo = getAjuste(clave);
  if (ultimo && Date.now() - new Date(ultimo).getTime() < 6 * 3600 * 1000) return;
  setAjuste(clave, new Date().toISOString());
  const c = getContacto(tel);
  const quien = c.nombre_completo || c.nombre_whatsapp || '';
  const como =
    motivo === 'pausa general'
      ? 'Mariana está en pausa general, así que no le respondió.\nPara reactivarla: "activa todo"'
      : `Estás en modo prueba y este número no está autorizado, así que Mariana no le respondió.\nPara que le responda: "prueba ${tel}" · para soltarla con todos: "prueba off"`;
  await avisarAdmin(`📩 Te escribió ${quien} +${tel}:\n"${texto.slice(0, 200)}"\n${como}\nTambién puedes responderle tú desde la app.`);
}

// ------------------------------------------------------- Respuestas automáticas de Meta
const esTextoAutomatico = (t) => !!t && (negocio.respuestasAutomaticas || []).some((x) => String(t).includes(x));
/** Un eco que no escribió el Dr.: el texto de una respuesta automática, o uno que salió segundos después del mensaje del paciente. */
function esRespuestaAutomatica(ev) {
  if (esTextoAutomatico(ev.texto)) return true;
  const c = getContacto(ev.telefono);
  const seg = c.ultimo_entrante ? (Date.now() - new Date(c.ultimo_entrante).getTime()) / 1000 : Infinity;
  return ev.canal === 'instagram' && seg <= Number(process.env.SEGUNDOS_RESPUESTA_AUTOMATICA || 15);
}

/** Al arrancar: quien quedó en pausa solo por la respuesta automática del anuncio vuelve con Mariana, y si esperaba respuesta, se le contesta. */
export function repararPausasPorAnuncio() {
  const db = getDb();
  const filas = db.prepare(`SELECT id, telefono, texto FROM mensajes WHERE rol = 'assistant' AND texto LIKE ?`).all(`${PREFIJO_DR}%`);
  const reparados = new Set();
  for (const m of filas) {
    if (!esTextoAutomatico(m.texto.slice(PREFIJO_DR.length))) continue;
    db.prepare('UPDATE mensajes SET texto = ? WHERE id = ?').run(PREFIJO_AUTO + m.texto.slice(PREFIJO_DR.length), m.id);
    reparados.add(m.telefono);
  }
  for (const tel of reparados) {
    const otroDelDr = db.prepare(`SELECT 1 FROM mensajes WHERE telefono = ? AND rol = 'assistant' AND texto LIKE ?`).get(tel, `${PREFIJO_DR}%`);
    if (otroDelDr) continue; // ahí sí escribió el Dr. en persona: se respeta su pausa
    updateContacto(tel, { pausado_hasta: null });
    const ultimo = db.prepare('SELECT rol, creado FROM mensajes WHERE telefono = ? ORDER BY id DESC LIMIT 1').get(tel);
    const reciente = ultimo && Date.now() - new Date(ultimo.creado.replace(' ', 'T') + 'Z').getTime() < 23 * 3600e3;
    console.log(`[${tel}] la pausa era por la respuesta automática del anuncio: Mariana retoma`);
    if (ultimo?.rol === 'user' && reciente) encolar(tel);
  }
  return [...reparados];
}

// ------------------------------------------------------- Manejo de eventos
async function manejarEvento(ev) {
  if (yaProcesado(ev.waId)) return;

  if (ev.tipo === 'fallo') {
    const motivo = motivoFallo(ev.codigo, ev.detalle);
    console.error('[NO ENTREGADO]', ev.telefono, ev.codigo, ev.detalle);
    for (const o of ordenesAbiertasDe(ev.telefono)) updateOrden(o.id, { estado: 'error', detalle: `No le llegó: ${motivo}`.slice(0, 300) });
    if (config.adminPhones.includes(ev.telefono)) return; // un aviso al Dr. que falló: no se le avisa de nuevo (evita un bucle)
    const c = getContacto(ev.telefono);
    const clave = 'aviso_fallo:' + ev.telefono;
    const ultimo = getAjuste(clave);
    if (ultimo && Date.now() - new Date(ultimo).getTime() < 3600_000) return; // uno por hora por persona
    setAjuste(clave, new Date().toISOString());
    await avisarAdmin(`⚠️ No le llegó el WhatsApp a ${c.nombre_completo || c.nombre_whatsapp || ''} +${ev.telefono}: ${motivo}.`).catch(() => {});
    return;
  }

  // Adolfo respondió desde la app de WhatsApp Business (o de Instagram) → el bot se calla un rato en ese chat
  if (ev.tipo === 'eco') {
    if (ev.canal === 'instagram') {
      // Instagram también avisa de los mensajes que mandó Mariana: esos no cuentan como el Dr. respondiendo
      await new Promise((r) => setTimeout(r, Number(process.env.ESPERA_ECO_IG_MS ?? 2500)));
      if (ig.esPropio(ev.waId, ev.texto)) return;
    }
    if (esRespuestaAutomatica(ev)) {
      // La respuesta automática del anuncio: no la escribió el Dr. → Mariana sigue la conversación
      if (ev.texto) addMensaje(ev.telefono, 'assistant', `${PREFIJO_AUTO}${ev.texto}`);
      updateContacto(ev.telefono, { ultimo_saliente: new Date().toISOString() });
      return;
    }
    if (ev.texto) addMensaje(ev.telefono, 'assistant', `${PREFIJO_DR}${ev.texto}`);
    updateContacto(ev.telefono, {
      pausado_hasta: DateTime.now().plus({ hours: PAUSA_TRAS_HUMANO_H }).toISO(),
      ultimo_saliente: new Date().toISOString(),
    });
    console.log(`[${ev.telefono}] el Dr. respondió a mano: Mariana en pausa ${PAUSA_TRAS_HUMANO_H} h`);
    return;
  }

  const tel = ev.telefono;

  // Comandos de Adolfo
  if (config.adminPhones.includes(tel)) {
    updateContacto(tel, { ultimo_entrante: new Date().toISOString() });
    // El Dr. también puede mandarle notas de voz a Mariana: se transcriben y se tratan como texto
    let texto = ev.texto || '';
    if (ev.clase === 'audio') {
      const t = await textoDeNotaDeVoz(ev);
      texto = t.startsWith('[Nota de voz, transcrita] ') ? t.slice('[Nota de voz, transcrita] '.length) : '';
      if (!texto) return enviar(tel, 'No pude escuchar tu nota de voz 🙏 ¿Me la escribes?').catch(() => {});
    }
    if (!texto.trim()) return enviar(tel, 'Por ahora solo entiendo texto y notas de voz 🙏').catch(() => {});
    await comandoAdmin(tel, texto);
    return;
  }

  const contacto = getContacto(tel);
  const cambios = { ultimo_entrante: new Date().toISOString(), seguimientos_enviados: 0 };
  if (ev.canal === 'instagram' && !contacto.nombre_whatsapp) ev.nombre = await ig.perfil(tel);
  if (ev.nombre && ev.nombre !== contacto.nombre_whatsapp) cambios.nombre_whatsapp = ev.nombre;
  if (ev.referral && !contacto.origen) {
    const { headline, body, source_url, source_type, source_id } = ev.referral;
    cambios.origen = JSON.stringify({ headline, body, source_url, source_type, source_id, fecha: new Date().toISOString() });
  }
  if (contacto.estado === 'perdido') cambios.estado = 'conversando'; // volvió a escribir
  updateContacto(tel, cambios);

  // Texto que queda en el historial
  let texto = ev.texto || '';
  if (ev.clase === 'audio') texto = await textoDeNotaDeVoz(ev);
  if (ev.clase === 'image') texto = `[Envió una imagen]${texto ? ' ' + texto : ''}`;
  if (ev.clase === 'document') texto = `[Envió un archivo${ev.media?.nombre ? ' ' + ev.media.nombre : ''}]${texto ? ' ' + texto : ''}`;
  if (ev.clase === 'video') texto = '[Envió un video, que no puedes ver]';
  if (!texto) return; // reacciones, etc.
  addMensaje(tel, 'user', texto);

  // Pausa general o modo prueba: Mariana no responde y le avisa al Dr. Adolfo (máx. 1 aviso cada 6 h por persona)
  const bloqueo = motivoBloqueo(tel);
  if (bloqueo) {
    await avisarBloqueado(tel, bloqueo, texto);
    return;
  }

  if (!botActivo(getContacto(tel))) return; // pausado: Adolfo responde a mano

  if (ev.canal !== 'instagram') marcarLeido(ev.waId);

  // Botón "Confirmo" del recordatorio: respuesta inmediata, sin gastar en Claude
  if (ev.botonId?.startsWith('conf_')) {
    const cita = getCita(Number(ev.botonId.slice(5)));
    if (cita && clavesVinculadas(tel).includes(cita.telefono) && cita.estado === 'confirmada') {
      const n = updateCita(cita.id, { estado: 'asistencia_confirmada' });
      if (n.web_id) await confirmarAsistenciaWeb(n.web_id).catch((e) => console.error('Asistencia web', e.message));
      else await actualizarEvento(n.event_id, { colorId: COLORES.asistencia_confirmada });
      await enviar(tel, `¡Gracias! Te esperamos el ${etiquetaFechaHora(cita.inicio)} 😊\n📍 ${negocio.direccion}`);
      await citaDeOrdenConfirmada(cita.id, { enviarConfirmacion: false }).catch((e) => console.error('Orden', e.message));
      return;
    }
  }

  let adjunto = null;
  if (ev.media && (ev.media.mime?.startsWith('image/') || ev.media.mime === 'application/pdf')) {
    adjunto = ev.media.url
      ? ig.descargarUrl(ev.media.url).then((m) => m && { ...m, nombre: ev.media.nombre })
      : descargarMedia(ev.media.id).then((m) => m && { ...m, mime: ev.media.mime, nombre: ev.media.nombre });
  }
  encolar(tel, adjunto);
}

function recibirInstagram(req, res) {
  if (!ig.webhookAutenticoIG(req)) return res.sendStatus(401);
  res.sendStatus(200);
  for (const ev of ig.parsearWebhookIG(req.body)) {
    manejarEvento(ev).catch((e) => console.error('Error con evento de Instagram', ev.waId, e));
  }
}

// ------------------------------------------------------------------ Server
export function crearApp() {
  const app = express();
  app.use(express.json({ limit: '5mb', verify: (req, _res, buf) => (req.rawBody = buf) }));

  app.get('/', (_req, res) => res.send('Agente del Dr. Adolfo Montenegro funcionando ✅'));
  rutasApi(app);

  // Verificación del webhook (Meta la llama una vez al configurarlo)
  app.get('/webhook', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.waVerifyToken()) {
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge']));
    }
    res.sendStatus(403);
  });

  app.post('/webhook', (req, res) => {
    if (req.body?.object === 'instagram') return recibirInstagram(req, res);
    if (!webhookAutentico(req)) return res.sendStatus(401);
    res.sendStatus(200); // Meta exige responder rápido; el trabajo sigue en segundo plano
    for (const ev of parsearWebhook(req.body)) {
      manejarEvento(ev).catch((e) => console.error('Error con evento', ev.waId, e));
    }
  });

  // Instagram (DMs): Meta llama directo a esta dirección
  app.get('/webhook/instagram', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === ig.igVerifyToken()) {
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge']));
    }
    res.sendStatus(403);
  });
  app.post('/webhook/instagram', recibirInstagram);

  return app;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  getDb();
  crearApp().listen(config.port, () => console.log(`Escuchando en el puerto ${config.port}`));
  try {
    repararPausasPorAnuncio();
  } catch (e) {
    console.error('Reparar pausas', e.message);
  }
  iniciarProgramador();
}

export { manejarEvento };
