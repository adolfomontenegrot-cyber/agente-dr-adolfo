// CRM: los leads de Instagram y WhatsApp con su etapa, para la pestaña "Leads" del panel de Albar.
// La fuente es la base de Mariana (contactos, mensajes y citas); el panel la lee por la API /api/crm.
import { DateTime } from 'luxon';
import { config } from './config.js';
import { getDb, getContacto, updateContacto, getPaciente, getHistorial, addMensaje } from './db.js';
import { esInstagram, enviarTexto as enviarIG } from './instagram.js';
import { enviarTexto as enviarWA, ventanaAbierta } from './whatsapp.js';

/** Así queda en el historial lo que escribe el Dr. (desde su app o desde el panel): Mariana lo lee como contexto. */
export const PREFIJO_DR = '[Respondió el Dr. Adolfo personalmente] ';
/** Lo que Meta manda solo desde la cuenta (respuesta automática del anuncio): queda como contexto, sin pausar a Mariana. */
export const PREFIJO_AUTO = '[Respuesta automática del anuncio, ya enviada al paciente] ';
const quienEscribio = (m) => (m.rol === 'user' ? 'paciente' : String(m.texto).startsWith(PREFIJO_DR) ? 'doctor' : 'mariana');
const sinPrefijo = (t) => [PREFIJO_DR, PREFIJO_AUTO].reduce((x, p) => (x.startsWith(p) ? x.slice(p.length) : x), String(t));

export const ETAPAS = [
  { id: 'nuevo', nombre: 'Nuevo' },
  { id: 'conversando', nombre: 'Conversando' },
  { id: 'agendo', nombre: 'Agendó (sin pagar)' },
  { id: 'confirmado', nombre: 'Hora confirmada' },
  { id: 'vino', nombre: 'Vino' },
  { id: 'tratamiento', nombre: 'En tratamiento' },
  { id: 'perdido', nombre: 'Perdido' },
];

const ACTIVAS = ['pendiente_pago', 'confirmada', 'asistencia_confirmada'];

function citasDe(claves) {
  if (!claves.length) return [];
  const marcas = claves.map(() => '?').join(',');
  return getDb().prepare(`SELECT * FROM citas WHERE telefono IN (${marcas}) ORDER BY inicio`).all(...claves);
}

/** En qué etapa va la persona, según lo que pasó con Mariana y en la agenda. */
export function etapaDe(c, citas, paciente, ahora = DateTime.now()) {
  if (paciente?.estado === 'en_tratamiento') return 'tratamiento';
  const futuras = citas.filter((x) => ACTIVAS.includes(x.estado) && DateTime.fromISO(x.inicio) > ahora);
  if (futuras.some((x) => x.estado !== 'pendiente_pago')) return 'confirmado';
  if (futuras.length) return 'agendo';
  const pasadas = citas.filter((x) => ['confirmada', 'asistencia_confirmada'].includes(x.estado) && DateTime.fromISO(x.inicio) <= ahora);
  if (pasadas.length || paciente) return 'vino';
  if (c.estado === 'perdido') return 'perdido';
  if (citas.some((x) => ['liberada', 'cancelada'].includes(x.estado))) return 'perdido';
  if (c.motivo || c.estado === 'conversando') return 'conversando';
  return 'nuevo';
}

const iso = (sqlUtc) => (sqlUtc ? DateTime.fromSQL(sqlUtc, { zone: 'utc' }).toISO() : null);

/** Un lead tal como lo muestra el panel. */
export function vistaLead(c, ahora = DateTime.now()) {
  const ig = c.telefono.startsWith('ig:');
  const wa = ig ? c.wa : c.telefono;
  const claves = [...new Set([c.telefono, c.wa, c.ig].filter(Boolean))];
  const citas = citasDe(claves);
  const paciente = wa ? getPaciente(wa) : null;
  const ultimo = getDb()
    .prepare(`SELECT rol, texto, creado FROM mensajes WHERE telefono IN (${claves.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`)
    .get(...claves);
  let origen = null;
  try {
    origen = c.origen ? JSON.parse(c.origen) : null;
  } catch {}
  const proxima = citas.find((x) => ACTIVAS.includes(x.estado) && DateTime.fromISO(x.inicio) > ahora);
  const pausado = !c.bot_activo || (c.pausado_hasta && new Date(c.pausado_hasta) > new Date(ahora.toISO()));
  // Hasta cuándo se le puede escribir un mensaje libre (24 h desde su último mensaje, por cualquiera de sus chats)
  const entrantes = claves.map((k) => (k === c.telefono ? c : getDb().prepare('SELECT ultimo_entrante FROM contactos WHERE telefono = ?').get(k))?.ultimo_entrante).filter(Boolean);
  const ultimoEntrante = entrantes.sort().at(-1);
  const cierre = ultimoEntrante ? DateTime.fromISO(ultimoEntrante).plus({ hours: 23.5 }) : null;
  return {
    clave: c.telefono,
    canal: ig ? 'instagram' : 'whatsapp',
    tambien: ig ? (c.wa ? 'whatsapp' : null) : c.ig ? 'instagram' : null,
    nombre: c.nombre_completo || c.nombre_whatsapp || '',
    telefono: wa || null,
    anuncio: origen?.headline || (origen ? 'Anuncio' : null),
    motivo: c.motivo || '',
    temperatura: c.calificacion || '',
    notas: c.notas || '',
    etapa: etapaDe(c, citas, paciente, ahora),
    pacienteConocido: !!paciente,
    proximaCita: proxima ? { inicio: proxima.inicio, estado: proxima.estado } : null,
    ultimoMensaje: ultimo ? { de: quienEscribio(ultimo), texto: sinPrefijo(ultimo.texto).slice(0, 140), cuando: iso(ultimo.creado) } : null,
    esperaRespuesta: ultimo?.rol === 'user',
    marianaActiva: !pausado,
    puedeEscribirHasta: cierre && cierre > ahora ? cierre.toISO() : null,
    creado: iso(c.creado),
  };
}

/** Leads de los últimos días. El WhatsApp de alguien que llegó por Instagram se muestra junto a su Instagram. */
export function listarLeads({ dias = 60, ahora = DateTime.now() } = {}) {
  const desde = ahora.minus({ days: dias }).toUTC().toFormat('yyyy-MM-dd HH:mm:ss');
  const contactos = getDb()
    .prepare(
      `SELECT c.* FROM contactos c
       WHERE c.telefono NOT LIKE 'admin:%'
         AND EXISTS (SELECT 1 FROM mensajes m WHERE m.telefono = c.telefono AND m.rol = 'user' AND m.creado >= ?)`
    )
    .all(desde)
    .filter((c) => !config.adminPhones.includes(c.telefono))
    .filter((c) => !(c.ig && !c.telefono.startsWith('ig:'))); // el WhatsApp vinculado va dentro del lead de Instagram
  return contactos.map((c) => vistaLead(c, ahora)).sort((a, b) => (b.ultimoMensaje?.cuando || '').localeCompare(a.ultimoMensaje?.cuando || ''));
}

/** La conversación completa (Instagram y WhatsApp juntos si están vinculados). */
export function conversacion(clave, limite = 150) {
  const c = getContacto(clave);
  const claves = [...new Set([clave, c.wa, c.ig].filter(Boolean))];
  return claves
    .flatMap((k) => getHistorial(k, limite).map((m) => ({ ...m, canal: k.startsWith('ig:') ? 'instagram' : 'whatsapp' })))
    .sort((a, b) => a.creado.localeCompare(b.creado))
    .slice(-limite)
    .map((m) => ({ de: quienEscribio(m), texto: sinPrefijo(m.texto), cuando: iso(m.creado), canal: m.canal }));
}

/** Pausar o reactivar a Mariana con esa persona (en sus dos chats). */
export function marianaCon(clave, activa) {
  const c = getContacto(clave);
  for (const k of [...new Set([clave, c.wa, c.ig].filter(Boolean))]) {
    updateContacto(k, activa ? { bot_activo: 1, pausado_hasta: null } : { bot_activo: 0 });
  }
}

/** Marcar a mano como perdido (o volver a conversando) y guardar una nota. */
export function editarLead(clave, { perdido, notas } = {}) {
  const cambios = {};
  if (perdido === true) cambios.estado = 'perdido';
  if (perdido === false) cambios.estado = 'conversando';
  if (typeof notas === 'string') cambios.notas = notas.slice(0, 2000);
  updateContacto(clave, cambios);
}

/** El Dr. le escribe desde el panel: sale por el chat (Instagram o WhatsApp) donde la persona escribió último,
 *  queda en el historial como suyo y Mariana se pausa con esa persona hasta que él la reactive. */
export async function mensajeDelDoctor(clave, texto, ahora = new Date()) {
  const c = getContacto(clave);
  const chats = [...new Set([clave, c.wa, c.ig].filter(Boolean))]
    .map((k) => getContacto(k))
    .filter((x) => ventanaAbierta(x.ultimo_entrante, ahora))
    .sort((a, b) => String(b.ultimo_entrante).localeCompare(String(a.ultimo_entrante)));
  if (!chats.length) {
    throw new Error('Pasaron más de 24 h desde su último mensaje: Meta no deja mandarle un mensaje libre. Llámalo o escríbele desde tu teléfono.');
  }
  const destino = chats[0].telefono;
  if (esInstagram(destino)) await enviarIG(destino, texto);
  else await enviarWA(destino, texto);
  addMensaje(destino, 'assistant', PREFIJO_DR + texto);
  updateContacto(destino, { ultimo_saliente: ahora.toISOString() });
  marianaCon(clave, false);
  return { ok: true, canal: esInstagram(destino) ? 'instagram' : 'whatsapp' };
}
