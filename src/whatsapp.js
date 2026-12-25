// Envío y recepción de mensajes por WhatsApp Cloud API, directo con Meta o a través de 360dialog.
import crypto from 'node:crypto';
import { config } from './config.js';
import { motivoBloqueo } from './control.js';

const es360 = () => config.waProvider === '360dialog';
const esDualhook = () => config.waProvider === 'dualhook';
const base = () =>
  es360()
    ? config.d360Base
    : esDualhook()
      ? 'https://api.dualhook.com/v25.0' // misma forma que la API de Meta; la clave es dh_live_…
      : `https://graph.facebook.com/${config.graphVersion}`;
const authHeaders = () =>
  es360() ? { 'D360-API-KEY': config.d360ApiKey() } : { Authorization: `Bearer ${config.waToken()}` };

async function graph(pathname, body) {
  if (config.dryRun) {
    if (process.env.MODO_CHAT === 'true') {
      if (body.type === 'text') console.log(`\n🤖 (a +${body.to})\n${body.text.body}`);
      if (body.type === 'interactive')
        console.log(`\n🤖 (a +${body.to})\n${body.interactive.body.text}\n[${body.interactive.action.buttons.map((b) => b.reply.title).join('] [')}]`);
      if (body.type === 'template') console.log(`\n🤖 [plantilla ${body.template.name}] a +${body.to}`);
    } else {
      console.log('[DRY_RUN → WhatsApp]', JSON.stringify(body));
    }
    return { messages: [{ id: 'dry-' + Date.now() }] };
  }
  const res = await fetch(`${base()}/${pathname}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`WhatsApp API ${res.status}: ${JSON.stringify(data.error || data)}`);
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

const msgs = () => (es360() ? 'messages' : `${config.waPhoneNumberId()}/messages`);

// Última barrera: con pausa general o modo prueba no sale nada a números no autorizados.
function revisarDestino(to) {
  const motivo = motivoBloqueo(to);
  if (motivo) {
    const e = new Error(`No enviado a +${to}: ${motivo}`);
    e.bloqueado = true;
    throw e;
  }
}

export async function enviarTexto(to, texto) {
  revisarDestino(to);
  return graph(msgs(), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: texto, preview_url: false },
  });
}

/** Pin de ubicación (el mapa con el puntito rojo). */
export async function enviarUbicacion(to, { lat, lng, nombre, direccion }) {
  revisarDestino(to);
  return graph(msgs(), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'location',
    location: { latitude: lat, longitude: lng, name: nombre, address: direccion },
  });
}

// Hasta 3 botones; cada título máx. 20 caracteres.
export async function enviarBotones(to, texto, botones) {
  revisarDestino(to);
  return graph(msgs(), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: texto },
      action: {
        buttons: botones.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: b.titulo.slice(0, 20) },
        })),
      },
    },
  });
}

// Plantilla aprobada en Meta (única forma de escribir fuera de la ventana de 24 h).
export async function enviarPlantilla(to, nombre, parametros = []) {
  const components = parametros.length
    ? [{ type: 'body', parameters: parametros.map((t) => ({ type: 'text', text: String(t) })) }]
    : [];
  revisarDestino(to);
  return graph(msgs(), {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: { name: nombre, language: { code: config.templateLang }, components },
  });
}

// Marca como leído y muestra "escribiendo…" mientras Claude piensa.
export async function marcarLeido(messageId) {
  try {
    await graph(msgs(), {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: { type: 'text' },
    });
  } catch (e) {
    console.warn('No se pudo marcar como leído:', e.message);
  }
}

// Descarga una imagen o PDF que mandó el paciente (ej. comprobante de pago).
export async function descargarMedia(mediaId) {
  if (config.dryRun) return null;
  const auth = authHeaders();
  if (esDualhook()) {
    // Dualhook entrega los bytes directo en /{media_id}/content
    const r = await fetch(`${base()}/${mediaId}/content`, { headers: auth });
    if (!r.ok) throw new Error('Error al descargar archivo: ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    return { base64: buf.toString('base64'), mime: r.headers.get('content-type'), bytes: buf.length };
  }
  const meta = await fetch(`${base()}/${mediaId}`, { headers: auth }).then((r) => r.json());
  if (!meta.url) throw new Error('No se obtuvo la URL del archivo: ' + JSON.stringify(meta));
  const res = await fetch(urlDescarga(meta.url), { headers: auth, redirect: 'follow' });
  if (!res.ok) throw new Error('Error al descargar archivo: ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  return { base64: buf.toString('base64'), mime: meta.mime_type, bytes: buf.length };
}

// Con 360dialog el archivo se baja desde su servidor, no desde lookaside.fbsbx.com
export function urlDescarga(url) {
  if (!es360()) return url;
  const u = new URL(url.replace(/\\\//g, '/'));
  return config.d360Base.replace(/\/$/, '') + u.pathname + u.search;
}

// ¿El webhook es auténtico?
// Meta: firma HMAC con el App Secret. 360dialog: cabecera secreta que se registra al configurar el webhook.
export function webhookAutentico(req) {
  if (es360()) {
    const clave = process.env.WHATSAPP_VERIFY_TOKEN;
    return !clave || req.get('x-albar-token') === clave;
  }
  return firmaValida(req.rawBody || Buffer.from(''), req.get('x-hub-signature-256'));
}

export function firmaValida(rawBody, header) {
  if (!config.waAppSecret) return true;
  if (!header || !header.startsWith('sha256=')) return false;
  const esperado = crypto.createHmac('sha256', config.waAppSecret).update(rawBody).digest('hex');
  const recibido = header.slice(7);
  return (
    esperado.length === recibido.length &&
    crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recibido))
  );
}

/** Explicación simple de por qué Meta no entregó un mensaje. */
export function motivoFallo(codigo, detalle = '') {
  const m = {
    131042: 'falta el método de pago en la cuenta de WhatsApp de Mariana (Meta no cobra las plantillas)',
    131049: 'Meta frenó el mensaje de marketing para no saturar a esa persona; prueba en unos días o que te escriba primero',
    131050: 'esa persona bloqueó los mensajes de marketing de empresas',
    131026: 'ese número no tiene WhatsApp o no puede recibir el mensaje',
    131047: 'pasaron más de 24 h desde su último mensaje y no se usó plantilla',
    131051: 'tipo de mensaje no soportado',
    132001: 'la plantilla no existe o no está aprobada',
    130472: 'Meta no lo entregó (lo dejó fuera de un experimento propio)',
    131056: 'se le mandaron demasiados mensajes seguidos',
  };
  return m[codigo] || `Meta respondió: ${detalle || 'error ' + codigo}`;
}

// Convierte el JSON del webhook en una lista simple de eventos.
export function parsearWebhook(body) {
  const eventos = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const nombres = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));

      // Mensajes que escribe Adolfo desde la app de WhatsApp Business (modo coexistencia)
      if (change.field === 'smb_message_echoes') {
        for (const m of v.message_echoes || []) {
          eventos.push({ tipo: 'eco', telefono: m.to, texto: textoDe(m), waId: m.id });
        }
        continue;
      }

      // Meta avisa si un mensaje NO se pudo entregar (falta de pago, número sin WhatsApp, etc.)
      for (const st of v.statuses || []) {
        if (st.status !== 'failed') continue;
        const e = (st.errors || [])[0] || {};
        eventos.push({ tipo: 'fallo', telefono: st.recipient_id, waId: 'fallo:' + st.id, codigo: e.code, detalle: e.error_data?.details || e.title || e.message || '' });
      }

      for (const m of v.messages || []) {
        const ev = {
          tipo: 'mensaje',
          telefono: m.from,
          nombre: nombres[m.from],
          waId: m.id,
          clase: m.type,
          texto: textoDe(m),
          referral: m.referral || null, // viene si el paciente llegó desde un anuncio de Meta
          botonId: m.interactive?.button_reply?.id || null,
          media: null,
        };
        if (m.type === 'image') ev.media = { id: m.image.id, mime: m.image.mime_type, caption: m.image.caption };
        if (m.type === 'audio') ev.media = { id: m.audio.id, mime: m.audio.mime_type };
        if (m.type === 'document')
          ev.media = { id: m.document.id, mime: m.document.mime_type, nombre: m.document.filename, caption: m.document.caption };
        eventos.push(ev);
      }
    }
  }
  return eventos;
}

function textoDe(m) {
  switch (m.type) {
    case 'text':
      return m.text?.body || '';
    case 'interactive':
      return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
    case 'button': // respuesta a botón de plantilla
      return m.button?.text || m.button?.payload || '';
    case 'image':
      return m.image?.caption || '';
    case 'document':
      return m.document?.caption || '';
    case 'audio':
      return '';
    case 'location':
      return '[ubicación compartida]';
    case 'sticker':
      return '[sticker]';
    case 'reaction':
      return '';
    default:
      return '';
  }
}

// ¿Sigue abierta la ventana de 24 h para escribir texto libre?
export function ventanaAbierta(ultimoEntranteIso, ahora = new Date()) {
  if (!ultimoEntranteIso) return false;
  return ahora - new Date(ultimoEntranteIso) < 23.5 * 3600 * 1000;
}
