// Comandos que Adolfo le puede mandar al bot desde su número (el de ADMIN_PHONES).
import { DateTime } from 'luxon';
import { negocio } from './negocio.js';
import { getContacto, updateContacto, citasActivas, citasActivasDe, updateCita, getCita, addMensaje, ordenesPropuestas } from './db.js';
import * as web from './web.js';
import { enviar, legibleParaAdmin } from './salida.js';
import { etiquetaFechaHora, actualizarEvento, COLORES } from './calendar.js';
import { enviarTexto } from './whatsapp.js';
import { soloDigitos, plata } from './util.js';
import { procesarAdmin } from './admin-agente.js';
import { enviarLote } from './ordenes.js';
import { setPausaGeneral, setModoPrueba, autorizarPrueba, quitarPrueba, resumenControl, puedeHablarCon } from './control.js';

const AYUDA = `Puedes escribirme normal, por ejemplo:
"agenda a Yasna y a Jaime"
"invita a los que no han empezado periodontal"
"¿quién confirmó?"

Comandos rápidos:
estado → ¿Mariana está en pausa o en modo prueba?
pausa todo → Mariana deja de escribirle a todos
activa todo → Mariana vuelve a funcionar
prueba 56912345678 → autorizas ese número en modo prueba
quitar 56912345678 → lo sacas del modo prueba
prueba off → Mariana habla con todos · prueba on → solo con los autorizados
agenda → próximas citas (7 días)
libera 12 → cancela la cita #12 (queda libre) y le avisa al paciente
pausa 56912345678 → el bot deja de responder a ese número
activa 56912345678 → el bot vuelve a responder
pagado 56912345678 → marcas el abono como verificado
nopago 56912345678 → la hora vuelve a "pendiente de pago" y el bot se pausa para que hables tú
ficha 56912345678 → datos y notas del paciente`;

function telDe(arg) {
  if (/ig:/i.test(String(arg))) return 'ig:' + soloDigitos(arg); // persona de Instagram
  let t = soloDigitos(arg);
  if (t.length === 9 && t.startsWith('9')) t = '56' + t; // permite escribir 912345678
  return t;
}

// Un comando rápido es la palabra sola ("agenda", "ayuda") o la palabra + un teléfono ("pausa 912345678").
// Todo lo demás ("agenda a Yasna y a Jaime") lo entiende el asistente con Claude.
export const esComandoRapido = (texto) => {
  const t = texto.trim();
  return (
    /^(agenda|hoy|ayuda|comandos|estado|prueba)$/i.test(t) ||
    /^(pausa|activa)\s+todo$/i.test(t) ||
    /^prueba\s+(on|off)$/i.test(t) ||
    /^libera\s+#?\d{1,7}$/i.test(t) ||
    /^(pausa|activa|pagado|nopago|ficha|prueba|quitar)\s+(ig:\s*)?\+?[\d\s]{8,}$/i.test(t)
  );
};

// "sí", "envía", "dale"… cuando hay una propuesta esperando: se envía directo, sin pasar por Claude
export const esSiEnvia = (texto) =>
  /^\s*(s[ií]+|sip|ya|dale|ok(ey)?|okay|listo|confirmo|env[ií]a(l[oa]s?)?|manda(l[oa]s?)?|s[ií],?\s*(env[ií]a(l[oa]s?)?|manda(l[oa]s?)?|dale))\s*[.!👍]*\s*$/i.test(texto);

async function enviarPropuestaPendiente(adminTel, texto) {
  // Solo propuestas recientes (de las últimas 3 h): un "sí" no manda algo que se armó hace días
  const limite = Date.now() - 3 * 3600_000;
  const pendientes = ordenesPropuestas().filter((o) => !o.creado || new Date(o.creado.replace(' ', 'T') + 'Z').getTime() > limite);
  if (!pendientes.length) return false;
  const lote = pendientes.at(-1).lote;
  addMensaje(`admin:${adminTel}`, 'user', texto);
  const r = await enviarLote(lote);
  let msg;
  if (r.error) msg = `No pude enviar: ${r.error}`;
  else {
    msg = r.enviados ? `✅ Listo, envié ${r.enviados}. Las respuestas las voy tomando yo y te aviso.` : 'No se envió ninguna.';
    if (r.fallidos?.length) msg += `\nNo se pudo con: ${r.fallidos.map((f) => `${f.paciente} (${f.error})`).join(', ')}.`;
  }
  addMensaje(`admin:${adminTel}`, 'assistant', msg);
  await enviarTexto(adminTel, legibleParaAdmin(msg));
  return true;
}

export async function comandoAdmin(adminTel, texto) {
  if (esSiEnvia(texto) && (await enviarPropuestaPendiente(adminTel, texto))) return;
  if (!esComandoRapido(texto)) {
    try {
      return await procesarAdmin(adminTel, texto);
    } catch (e) {
      console.error('Asistente del Dr. Adolfo falló', e);
      const r = `Tuve un problema procesando eso: ${String(e.message).slice(0, 200)}`;
      await enviarTexto(adminTel, r);
      return r;
    }
  }
  const [cmd, ...resto] = texto.trim().split(/\s+/);
  const arg = resto.join('');
  const c = (cmd || '').toLowerCase();
  let r;

  const a = arg.toLowerCase();
  if (c === 'estado' || (c === 'prueba' && !arg)) {
    r = resumenControl();
  } else if (c === 'pausa' && a === 'todo') {
    setPausaGeneral(true);
    r = `⏸️ Listo, Mariana no le escribe a nadie (solo a ti). Si alguien le escribe, te aviso.\nPara reactivarla: "activa todo"`;
  } else if (c === 'activa' && a === 'todo') {
    setPausaGeneral(false);
    r = `▶️ Mariana vuelve a funcionar.\n${resumenControl()}`;
  } else if (c === 'prueba' && (a === 'on' || a === 'off')) {
    setModoPrueba(a === 'on');
    r = resumenControl();
  } else if (c === 'prueba' && arg) {
    autorizarPrueba(telDe(arg));
    setModoPrueba(true);
    r = `✅ +${telDe(arg)} autorizado.\n${resumenControl()}`;
  } else if (c === 'quitar' && arg) {
    quitarPrueba(telDe(arg));
    r = `Listo, +${telDe(arg)} salió del modo prueba.\n${resumenControl()}`;
  } else if (c === 'libera' && arg) {
    const cita = getCita(Number(soloDigitos(arg)));
    if (!cita || !['pendiente_pago', 'confirmada', 'asistencia_confirmada'].includes(cita.estado)) {
      r = `No encontré una cita activa #${soloDigitos(arg)}.`;
    } else {
      try {
        if (cita.web_id) await web.cancelar(cita.web_id);
        updateCita(cita.id, { estado: 'liberada' });
        const p = getContacto(cita.telefono);
        const nombre = (p.nombre_completo || p.nombre_whatsapp || '').split(' ')[0];
        let avisado = false;
        if (puedeHablarCon(cita.telefono)) {
          await enviar(
            cita.telefono,
            `Hola${nombre ? ' ' + nombre : ''}, ¿cómo estás? Como no alcanzamos a confirmar tu hora de ${etiquetaFechaHora(cita.inicio)}, la liberamos 🙏\nSi quieres, te busco otra.`
          ).then(() => (avisado = true)).catch(() => {});
        }
        r = `🔓 Listo, la hora de ${p.nombre_completo || p.nombre_whatsapp || '+' + cita.telefono} (${etiquetaFechaHora(cita.inicio)}) quedó libre.` +
          (avisado ? ' Le avisé y le ofrecí reagendar.' : ' No le pude escribir: avísale tú.');
      } catch (e) {
        r = `No pude liberar la cita #${cita.id}: ${String(e.message).slice(0, 150)}`;
      }
    }
  } else if (c === 'agenda' || c === 'hoy') {
    const hasta = DateTime.now().plus({ days: 7 });
    const lista = citasActivas().filter((x) => DateTime.fromISO(x.inicio) <= hasta && DateTime.fromISO(x.inicio) >= DateTime.now().minus({ hours: 2 }));
    r = lista.length
      ? lista
          .map((x) => {
            const p = getContacto(x.telefono);
            const est = { pendiente_pago: '🟡 sin pago', confirmada: '✅', asistencia_confirmada: '✅✅ confirmó' }[x.estado];
            return `${etiquetaFechaHora(x.inicio)} · ${negocio.tiposCita[x.tipo]?.nombre} · ${p.nombre_completo || p.nombre_whatsapp || '+' + x.telefono} ${est}`;
          })
          .join('\n')
      : 'No hay citas en los próximos 7 días.';
  } else if (c === 'pausa' && arg) {
    const t = telDe(arg);
    updateContacto(t, { bot_activo: 0 });
    r = `Listo, el bot no responderá a +${t} hasta que escribas "activa ${t}".`;
  } else if (c === 'activa' && arg) {
    const t = telDe(arg);
    updateContacto(t, { bot_activo: 1, pausado_hasta: null });
    r = `Listo, el bot vuelve a responder a +${t}.`;
  } else if (c === 'pagado' && arg) {
    const t = telDe(arg);
    const cita = citasActivasDe(t).find((x) => x.abono);
    if (cita) updateCita(cita.id, { pago_verificado: 1 });
    r = cita ? `✅ Abono verificado para la cita #${cita.id} (${etiquetaFechaHora(cita.inicio)}).` : `No encontré una cita activa con abono para +${t}.`;
  } else if (c === 'nopago' && arg) {
    const t = telDe(arg);
    const cita = citasActivasDe(t).find((x) => x.estado !== 'pendiente_pago' && x.abono);
    if (cita) {
      const n = updateCita(cita.id, { estado: 'pendiente_pago', pago_verificado: 0 });
      const p = getContacto(t);
      await actualizarEvento(n.event_id, {
        titulo: `🟡 PENDIENTE PAGO ${negocio.tiposCita[n.tipo]?.nombre} · ${p.nombre_completo || '+' + t}`,
        colorId: COLORES.pendiente_pago,
      });
      updateContacto(t, { bot_activo: 0 });
      r = `La cita #${cita.id} quedó pendiente de pago (${plata(cita.abono)}) y el bot está en pausa con +${t} para que le escribas tú.`;
    } else r = `No encontré una cita confirmada con abono para +${t}.`;
  } else if (c === 'ficha' && arg) {
    const t = telDe(arg);
    const p = getContacto(t);
    const citas = citasActivasDe(t);
    r = [
      `${p.nombre_completo || p.nombre_whatsapp || '-'} · +${t}`,
      `RUT ${p.rut || '-'} · nac. ${p.fecha_nacimiento || '-'} · ${p.correo || '-'}`,
      `Motivo: ${p.motivo || '-'}`,
      `Clínico: ${p.sintomas || '-'}`,
      `Calificación: ${p.calificacion || '-'} · estado: ${p.estado} · bot ${p.bot_activo ? 'activo' : 'en pausa'}`,
      `Notas: ${p.notas || '-'}`,
      ...citas.map((x) => `Cita #${x.id}: ${etiquetaFechaHora(x.inicio)} (${x.estado})`),
    ].join('\n');
  } else {
    r = AYUDA;
  }

  r = legibleParaAdmin(r);
  await enviarTexto(adminTel, r);
  return r;
}
