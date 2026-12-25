// Todo lo que el bot manda pasa por aquí: envía, guarda en el historial y avisa a Adolfo.
import { config } from './config.js';
import { addMensaje, getContacto, updateContacto } from './db.js';
import { enviarTexto, enviarBotones, enviarPlantilla, ventanaAbierta, enviarUbicacion as enviarPinWa } from './whatsapp.js';
import * as ig from './instagram.js';

export async function enviar(telefono, texto) {
  if (ig.esInstagram(telefono)) await ig.enviarTexto(telefono, texto);
  else await enviarTexto(telefono, texto);
  addMensaje(telefono, 'assistant', texto);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

/** Manda la ubicación de la consulta: pin con mapa en WhatsApp, link de Google Maps en Instagram. */
export async function enviarUbicacion(telefono, u) {
  const mapa = `https://www.google.com/maps/search/?api=1&query=${u.lat},${u.lng}`;
  if (ig.esInstagram(telefono)) await ig.enviarTexto(telefono, `📍 ${u.direccion}\n${mapa}`);
  else await enviarPinWa(telefono, u);
  addMensaje(telefono, 'assistant', `[Ubicación enviada: ${u.direccion}]`);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

export async function enviarConBotones(telefono, texto, botones) {
  if (ig.esInstagram(telefono)) await ig.enviarBotones(telefono, texto, botones);
  else await enviarBotones(telefono, texto, botones);
  addMensaje(telefono, 'assistant', `${texto}\n[botones: ${botones.map((b) => b.titulo).join(' / ')}]`);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

// Instagram no tiene plantillas: si la persona llegó por Instagram, la plantilla va a su WhatsApp
export async function enviarPlantillaRegistrada(telefono, nombre, params, textoParaHistorial) {
  if (ig.esInstagram(telefono)) {
    const wa = getContacto(telefono).wa;
    if (!wa) throw new Error('template: escribió por Instagram, pasaron 24 h y no dejó su WhatsApp');
    await enviarPlantilla(wa, nombre, params);
    addMensaje(wa, 'assistant', textoParaHistorial);
    updateContacto(wa, { ultimo_saliente: new Date().toISOString() });
  } else {
    await enviarPlantilla(telefono, nombre, params);
  }
  addMensaje(telefono, 'assistant', textoParaHistorial);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

// Aviso a Adolfo (y a quien esté en ADMIN_PHONES).
// Si escribió al bot en las últimas 24 h va como texto; si no, por plantilla (si está configurada).
// "+ig:123" no es un teléfono: en los avisos al Dr. se muestra como chat de Instagram
export const legibleParaAdmin = (t) => String(t).replace(/\+ig:(\d+)/g, '📸 Instagram ig:$1');

export async function avisarAdmin(texto) {
  texto = legibleParaAdmin(texto);
  console.log('[AVISO ADMIN]', texto);
  for (const tel of config.adminPhones) {
    try {
      const c = getContacto(tel);
      if (ventanaAbierta(c.ultimo_entrante)) {
        await enviarTexto(tel, texto);
      } else if (config.tplAvisoAdmin) {
        // Los parámetros de plantilla no aceptan saltos de línea
        const plano = texto.replace(/\s*\n+\s*/g, ' · ').slice(0, 1000);
        await enviarPlantilla(tel, config.tplAvisoAdmin, [plano]);
      } else {
        console.warn(
          `No se pudo avisar a ${tel}: ventana de 24 h cerrada y no hay TEMPLATE_AVISO_ADMIN. ` +
            'Escríbele cualquier cosa al bot desde tu número una vez al día para mantenerla abierta.'
        );
      }
    } catch (e) {
      console.error('Error avisando al admin', tel, e.message);
    }
  }
}
