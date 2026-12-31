// El cerebro: arma la conversación, llama a Claude, ejecuta herramientas y envía la respuesta.
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { getContacto, updateContacto, getHistorial, citasActivasDe, citasActivasVinculadas, getPaciente, ordenesAbiertasDe } from './db.js';
import { esInstagram } from './instagram.js';
import { nombreCompleto, sincronizarPacientes } from './pacientes.js';
import { promptFijo, promptAdolfo, textoCatalogo, contextoPaciente } from './prompt.js';
import * as local from './herramientas.js';
import * as enWeb from './herramientas-web.js';
import { catalogo } from './web.js';
import { enviar, avisarAdmin } from './salida.js';

let cliente;
const claude = () => (cliente ??= new Anthropic({ apiKey: config.anthropicApiKey() }));
export const _usarClienteDePrueba = (c) => (cliente = c); // solo para tests

const MAX_VUELTAS = 8;

// Convierte el historial guardado al formato de Claude (alternando user/assistant).
export function armarMensajes(historial) {
  const out = [];
  for (const m of historial) {
    if (!String(m.texto || '').trim()) continue; // un mensaje vacío (ej. audio sin texto) rompe la llamada a Claude
    const rol = m.rol === 'assistant' ? 'assistant' : 'user';
    const ultimo = out[out.length - 1];
    if (ultimo && ultimo.role === rol) ultimo.content += '\n' + m.texto;
    else out.push({ role: rol, content: m.texto });
  }
  if (out.length && out[0].role === 'assistant') {
    out.unshift({ role: 'user', content: '(La clínica escribió primero; el paciente aún no había hablado.)' });
  }
  return out;
}

/**
 * Procesa los mensajes nuevos de un paciente (ya guardados en el historial).
 * adjuntos: [{ base64, mime, nombre }] imágenes o PDFs del último mensaje.
 */
export async function procesarTurno({ telefono, adjuntos = [] }) {
  const turno = { telefono, tieneAdjunto: adjuntos.length > 0, confirmacionEnviada: false, derivado: false };
  const mensajes = armarMensajes(getHistorial(telefono, 40));
  if (!mensajes.length || mensajes[mensajes.length - 1].role !== 'user') return;

  // Adjuntar imágenes/PDF al último mensaje del paciente para que Claude los vea (ej. comprobante)
  if (adjuntos.length) {
    const ultimo = mensajes[mensajes.length - 1];
    const bloques = [];
    for (const a of adjuntos) {
      if (a.mime?.startsWith('image/') && ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(a.mime)) {
        bloques.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: a.base64 } });
      } else if (a.mime === 'application/pdf') {
        bloques.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.base64 } });
      }
    }
    ultimo.content = [...bloques, { type: 'text', text: ultimo.content || '(envió un archivo)' }];
    if (!bloques.length) turno.tieneAdjunto = false;
  }

  // Modo web: agenda, precios y pagos vienen de la web Albar
  const herramientas = config.modoWeb ? enWeb : local;
  const fijos = config.modoWeb
    ? [
        { type: 'text', text: promptAdolfo },
        { type: 'text', text: textoCatalogo(await catalogo()), cache_control: { type: 'ephemeral' } },
      ]
    : [{ type: 'text', text: promptFijo, cache_control: { type: 'ephemeral' } }];

  // El system queda fijo durante todo el turno: si cambia entre vueltas, Claude rechaza
  // sus propios bloques de "thinking" ("bound to a different conversation").
  // Si es paciente del Dr. Adolfo, sus datos ya están: no se los vuelve a pedir
  // Por Instagram se reconoce al paciente recién cuando deja su WhatsApp
  const telPaciente = esInstagram(telefono) ? getContacto(telefono).wa : telefono;
  if (config.modoWeb && telPaciente && !getPaciente(telPaciente)) {
    await sincronizarPacientes({ siPasaron: 2 * 60_000 }).catch((e) => console.error('Sincronizar pacientes:', e.message));
  }
  const paciente = telPaciente ? getPaciente(telPaciente) : null;
  if (paciente) {
    const c = getContacto(telefono);
    updateContacto(telefono, {
      nombre_completo: c.nombre_completo || nombreCompleto(paciente),
      correo: c.correo || paciente.correo || undefined,
      rut: c.rut || paciente.rut || undefined,
      estado: ['nuevo', 'conversando'].includes(c.estado) ? 'paciente' : undefined,
    });
  }
  const contexto = () =>
    contextoPaciente({
      contacto: getContacto(telefono),
      citas: citasActivasVinculadas(telefono),
      paciente,
      ordenes: ordenesAbiertasDe(telefono),
    });
  const system = [...fijos, { type: 'text', text: contexto() }];

  let textoFinal = '';
  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r = await claude().messages.create({
      model: config.model,
      max_tokens: 1024,
      system,
      tools: herramientas.definiciones,
      messages: mensajes,
    });

    const textos = r.content.filter((b) => b.type === 'text').map((b) => b.text);
    const usos = r.content.filter((b) => b.type === 'tool_use');

    if (r.stop_reason !== 'tool_use' || !usos.length) {
      textoFinal = textos.join('\n').trim();
      break;
    }

    mensajes.push({ role: 'assistant', content: r.content });
    const resultados = [];
    for (const u of usos) {
      let salida;
      try {
        salida = await herramientas.ejecutar(u.name, u.input || {}, turno);
      } catch (e) {
        console.error(`Herramienta ${u.name} falló:`, e);
        salida = { error: `Falló ${u.name}: ${e.message}. Si no se puede resolver, ofrece que el doctor le escriba.` };
      }
      console.log(`[${telefono}] ${u.name}`, JSON.stringify(u.input), '→', JSON.stringify(salida).slice(0, 300));
      resultados.push({
        type: 'tool_result',
        tool_use_id: u.id,
        content: JSON.stringify(salida),
        is_error: Boolean(salida?.error),
      });
    }
    // Lo que cambiaron las herramientas va junto a los resultados, no en el system
    resultados.push({ type: 'text', text: `(Ficha actualizada tras las herramientas)\n${contexto()}` });
    mensajes.push({ role: 'user', content: resultados });
  }

  // Si en este turno ya salió la confirmación (con el mapa), no se manda otro resumen repetido.
  // Solo pasa algo si Mariana tiene que preguntar algo de verdad.
  if (turno.confirmacionEnviada && !/\?/.test(textoFinal)) textoFinal = '';
  const partes = limpiar(textoFinal)
    .split(/\n\s*---+\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of partes) await enviar(telefono, p);
  return { partes, turno };
}

// Quita markdown que WhatsApp muestra mal.
function limpiar(t) {
  return String(t || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#+\s*/gm, '')
    .trim();
}

export async function procesarTurnoSeguro(args) {
  try {
    return await procesarTurno(args);
  } catch (e) {
    console.error('Error procesando turno', args.telefono, e);
    try {
      await enviar(args.telefono, 'Disculpa, tuve un problema para responderte 🙏 En un ratito te escribe el Dr. Adolfo.');
    } catch {}
    await avisarAdmin(`⚠️ El bot falló con +${args.telefono}: ${String(e.message).slice(0, 300)}\nRevisa ese chat.`);
  }
}

/**
 * Seguimiento que retoma donde quedó la conversación (si ya eligió hora y faltaba un dato, pide ese dato; si se le
 * ofrecieron horas, pregunta cuál le acomoda...). Si algo falla, se usa el texto fijo del paso.
 */
export async function redactarSeguimiento(telefono, textoFijo, { ultimo = false } = {}) {
  if (config.dryRun) return textoFijo;
  try {
    const mensajes = armarMensajes(getHistorial(telefono, 20));
    const pedido = '(Nota interna, no la ve el paciente: no ha respondido. Escribe ahora el mensaje de seguimiento.)';
    if (mensajes.at(-1)?.role === 'user') mensajes.at(-1).content += '\n' + pedido;
    else mensajes.push({ role: 'user', content: pedido });
    const r = await claude().messages.create({
      model: config.model,
      max_tokens: 200,
      system:
        `Eres ${config.nombreAsistente || 'Mariana'}, la asistente virtual (IA) del Dr. Adolfo Montenegro, dentista en Viña del Mar. ` +
        'El paciente dejó de responder. Escribe UN mensaje de seguimiento corto (máximo 2 líneas), cercano, en español de Chile y sin presionar, ' +
        'que retome exactamente donde quedó la conversación y lo acerque a agendar: si ya eligió hora y faltaba un dato, pide ese dato; ' +
        'si se le ofrecieron horas, pregúntale cuál le acomoda; si todavía no contó qué le pasa, pregúntale eso. ' +
        'No inventes horas, precios ni datos que no estén en la conversación. No te vuelvas a presentar. ' +
        (ultimo ? 'Es tu último mensaje: deja claro, con amabilidad, que no vas a insistir más. ' : '') +
        'Responde solo con el texto del mensaje.',
      messages: mensajes,
    });
    const texto = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    return texto && texto.length <= 400 ? texto : textoFijo;
  } catch (e) {
    console.error('Seguimiento con IA falló, uso el texto fijo', telefono, e.message);
    return textoFijo;
  }
}
