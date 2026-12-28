// Canal de Instagram: los DMs de @dradolfomontenegro con la API de Instagram (Instagram Login).
// Cada persona de Instagram es un contacto con clave "ig:<IGSID>". Mariana conversa igual que por WhatsApp;
// para agendar le pide su WhatsApp, porque Instagram solo deja responder dentro de 24 h y no tiene plantillas:
// la confirmación fuera de esa ventana y el recordatorio le llegan por WhatsApp.
import crypto from 'node:crypto';
import { config } from './config.js';
import { getAjuste, setAjuste } from './db.js';
import { motivoBloqueo } from './control.js';

export const PREFIJO = 'ig:';
export const esInstagram = (clave) => String(clave || '').startsWith(PREFIJO);
export const igsid = (clave) => String(clave).slice(PREFIJO.length);
export const claveIG = (id) => PREFIJO + id;

const token = () => getAjuste('ig_token') || process.env.INSTAGRAM_TOKEN || '';
// Token de Instagram Login ("IG…") → graph.instagram.com; token de usuario del sistema o de página ("EAA…", inicio de sesión unificado) → graph.facebook.com
const esTokenFacebook = () => token().startsWith('EAA');
const BASE = () =>
  (process.env.INSTAGRAM_API_URL || (esTokenFacebook() ? 'https://graph.facebook.com/v23.0' : 'https://graph.instagram.com/v23.0')).replace(/\/$/, '');
// Con token de Facebook, "me" es el usuario del sistema: hay que mandar desde la cuenta de Instagram (la aprende del webhook)
const cuentaIG = () => process.env.INSTAGRAM_ACCOUNT_ID || getAjuste('ig_cuenta') || '';
const rutaMensajes = () => (esTokenFacebook() && cuentaIG() ? `${cuentaIG()}/messages` : 'me/messages');
export const instagramActivo = () => Boolean(token());
export const igVerifyToken = () => process.env.INSTAGRAM_VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN || '';

// Mensajes que mandó Mariana (para no confundir sus propios "ecos" con el Dr. contestando a mano)
const enviados = new Map(); // mid o texto → timestamp
const recordar = (k) => {
  if (!k) return;
  enviados.set(k, Date.now());
  if (enviados.size > 500) for (const [key, t] of enviados) if (Date.now() - t > 3600_000) enviados.delete(key);
};
export const esPropio = (mid, texto) => enviados.has(mid) || (texto && enviados.has('t:' + texto.trim()));

async function api(ruta, { method = 'GET', body } = {}) {
  if (config.dryRun) {
    console.log('[DRY_RUN → Instagram]', JSON.stringify({ ruta, body }));
    return { message_id: 'dry_' + Math.random().toString(36).slice(2) };
  }
  const r = await fetch(`${BASE()}/${ruta}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(`Instagram ${r.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
    e.status = r.status;
    e.cuerpo = data;
    throw e;
  }
  return data;
}

function revisarDestino(clave) {
  const motivo = motivoBloqueo(clave);
  if (motivo) {
    const e = new Error(`No enviado a ${clave}: ${motivo}`);
    e.bloqueado = true;
    throw e;
  }
}

// Instagram acepta hasta 1000 caracteres por mensaje: los largos se parten por párrafos
export function partir(texto, max = 1000) {
  const partes = [];
  let actual = '';
  for (const linea of String(texto).split('\n')) {
    const candidato = actual ? actual + '\n' + linea : linea;
    if (candidato.length <= max) actual = candidato;
    else {
      if (actual) partes.push(actual);
      actual = linea.length <= max ? linea : linea.slice(0, max);
    }
  }
  if (actual) partes.push(actual);
  return partes;
}

async function mandar(clave, message) {
  const r = await api(rutaMensajes(), { method: 'POST', body: { recipient: { id: igsid(clave) }, message } });
  recordar(r.message_id);
  if (message.text) recordar('t:' + message.text.trim());
  return r;
}

export async function enviarTexto(clave, texto) {
  revisarDestino(clave);
  let r;
  for (const parte of partir(texto)) r = await mandar(clave, { text: parte });
  return r;
}

/** botones: [{ id, titulo }] → respuestas rápidas de Instagram */
export async function enviarBotones(clave, texto, botones) {
  revisarDestino(clave);
  return mandar(clave, {
    text: texto.slice(0, 1000),
    quick_replies: botones.slice(0, 13).map((b) => ({ content_type: 'text', title: b.titulo.slice(0, 20), payload: b.id })),
  });
}

/** Nombre del perfil de quien escribe (para saludarlo por su nombre) */
export async function perfil(clave) {
  try {
    const p = await api(`${igsid(clave)}?fields=name,username`);
    return p.name || (p.username ? '@' + p.username : null);
  } catch {
    return null;
  }
}

/** Descarga una foto o audio que mandaron por Instagram (vienen como link) */
export async function descargarUrl(url) {
  if (config.dryRun || !url) return null;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No se pudo descargar el archivo (${r.status})`);
  const mime = (r.headers.get('content-type') || 'application/octet-stream').split(';')[0];
  return { base64: Buffer.from(await r.arrayBuffer()).toString('base64'), mime };
}

export function webhookAutenticoIG(req) {
  const secreto = process.env.INSTAGRAM_APP_SECRET;
  if (!secreto) return true;
  const firma = req.get('x-hub-signature-256') || '';
  const esperado = 'sha256=' + crypto.createHmac('sha256', secreto).update(req.rawBody || '').digest('hex');
  return firma.length === esperado.length && crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperado));
}

/** Convierte el webhook de Instagram en los mismos eventos que usa WhatsApp. */
export function parsearWebhookIG(body) {
  if (body?.object !== 'instagram') return [];
  const eventos = [];
  for (const entry of body.entry || []) {
    const cuenta = String(entry.id);
    if (cuenta && cuenta !== 'undefined' && getAjuste('ig_cuenta') !== cuenta) setAjuste('ig_cuenta', cuenta);
    for (const m of entry.messaging || []) {
      const msg = m.message;
      if (!msg || msg.is_deleted || msg.is_unsupported) continue; // lecturas, reacciones, mensajes borrados
      const eco = Boolean(msg.is_echo) || String(m.sender?.id) === cuenta;
      const persona = eco ? m.recipient?.id : m.sender?.id;
      if (!persona) continue;
      const ev = {
        canal: 'instagram',
        tipo: eco ? 'eco' : 'mensaje',
        telefono: claveIG(persona),
        waId: msg.mid,
        texto: msg.text || '',
        clase: 'text',
        nombre: null,
      };
      if (msg.quick_reply?.payload) ev.botonId = msg.quick_reply.payload;
      const adj = (msg.attachments || [])[0];
      if (adj) {
        const url = adj.payload?.url;
        if (adj.type === 'image') Object.assign(ev, { clase: 'image', media: { url, mime: 'image/jpeg' } });
        else if (adj.type === 'audio') Object.assign(ev, { clase: 'audio', media: { url, mime: 'audio/mp4' } });
        else if (adj.type === 'video' || adj.type === 'ig_reel' || adj.type === 'reel') ev.clase = 'video';
        else if (adj.type === 'story_mention') ev.texto = ev.texto || '[Te mencionó en una historia]';
        else if (adj.type === 'share') ev.texto = ev.texto || '[Compartió una publicación]';
        else if (adj.type === 'file') Object.assign(ev, { clase: 'document', media: { url, mime: 'application/pdf' } });
      }
      const ref = msg.referral || m.referral;
      if (ref) {
        ev.referral = {
          headline: ref.ads_context_data?.ad_title || null,
          body: null,
          source_url: ref.ads_context_data?.photo_url || null,
          source_type: ref.source || 'instagram',
          source_id: ref.ad_id || null,
        };
      }
      eventos.push(ev);
    }
  }
  return eventos;
}

/** El token de Instagram dura 60 días: se renueva solo cada 20 días. */
export async function renovarToken(ahora = Date.now()) {
  if (!instagramActivo() || config.dryRun) return;
  // Con inicio de sesión unificado (graph.facebook.com) el token es de página o de usuario del sistema y no vence: no se renueva
  if (esTokenFacebook() || /graph\.facebook\.com/.test(BASE())) return;
  const ultima = getAjuste('ig_token_renovado');
  if (ultima && ahora - new Date(ultima).getTime() < 20 * 86400_000) return;
  // Un token recién creado no se puede renovar antes de 24 h: si falla, se reintenta cada 6 h
  const intento = getAjuste('ig_token_intento');
  if (intento && ahora - new Date(intento).getTime() < 6 * 3600_000) return;
  setAjuste('ig_token_intento', new Date(ahora).toISOString());
  const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token())}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error(`No se pudo renovar el token de Instagram: ${data.error?.message || r.status}`);
  setAjuste('ig_token', data.access_token);
  setAjuste('ig_token_renovado', new Date(ahora).toISOString());
}
