// Todo lo que el bot manda pasa por aquí: envía, guarda en el historial y avisa a Adolfo.
import { config } from './config.js';
import { addMensaje, getContacto, updateContacto } from './db.js';
import { enviarTexto, enviarBotones, enviarPlantilla, ventanaAbierta } from './whatsapp.js';

export async function enviar(telefono, texto) {
  await enviarTexto(telefono, texto);
  addMensaje(telefono, 'assistant', texto);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

export async function enviarConBotones(telefono, texto, botones) {
  await enviarBotones(telefono, texto, botones);
  addMensaje(telefono, 'assistant', `${texto}\n[botones: ${botones.map((b) => b.titulo).join(' / ')}]`);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

export async function enviarPlantillaRegistrada(telefono, nombre, params, textoParaHistorial) {
  await enviarPlantilla(telefono, nombre, params);
  addMensaje(telefono, 'assistant', textoParaHistorial);
  updateContacto(telefono, { ultimo_saliente: new Date().toISOString() });
}

// Aviso a Adolfo (y a quien esté en ADMIN_PHONES).
// Si escribió al bot en las últimas 24 h va como texto; si no, por plantilla (si está configurada).
export async function avisarAdmin(texto) {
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
