// Órdenes del Dr. Adolfo: agendar pacientes en bloque, invitar a comenzar o a control, y seguir sus respuestas.
// Lo usan el chat del Dr. Adolfo (admin-agente.js), el agente de pacientes (responder_orden) y la página privada.
import crypto from 'node:crypto';
import { motivoBloqueo } from './control.js';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';
import {
  getContacto, updateContacto, getPaciente, crearOrden, getOrden, updateOrden, ordenesDeLote, ordenesPropuestas,
  crearCita, getCita, updateCita, ordenDeCita, ordenesAbiertasDe,
} from './db.js';
import { etiquetaDia } from './calendar.js';
import { enviar, enviarPlantillaRegistrada, avisarAdmin } from './salida.js';
import { ventanaAbierta } from './whatsapp.js';
import { nombreCompleto, primerNombre } from './pacientes.js';
import { bloqueParaVarios, datosDeAgenda, reservasPorDia } from './bloques.js';
import * as web from './web.js';

const ZONA = negocio.zonaHoraria;
const nuevoLote = () => DateTime.now().setZone(ZONA).toFormat('yyyyLLdd-HHmm') + '-' + crypto.randomBytes(2).toString('hex');
const diaCorto = (fecha) => etiquetaDia(DateTime.fromISO(fecha, { zone: ZONA }));

/** Nombre del paciente para mostrarle al Dr. Adolfo. */
export function quien(telefono) {
  const p = getPaciente(telefono);
  if (p) return nombreCompleto(p);
  const c = getContacto(telefono);
  return c.nombre_completo || c.nombre_whatsapp || `+${telefono}`;
}

/** ¿El tratamiento pendiente es de encías (periodontitis, plan Encías Sanas…)? */
export const esPerio = (p) => /perio|enc[ií]as?\b|encias sanas|raspado|pulido radicular/i.test(String(p?.tratamientos || ''));

/** Nombre corto del tratamiento pendiente, para la plantilla de recaptura. */
export function tratamientoCorto(p) {
  const t = String(p?.tratamientos || '').split(';')[0].trim();
  if (!t || /^(nuevo )?plan de tratamiento$/i.test(t) || /^tratamiento$/i.test(t)) return 'salud de encías';
  // La plantilla ya dice "tu tratamiento de …": se quita la palabra repetida ("Tratamiento periodontal" → "periodoncia")
  const limpio = t.toLowerCase().replace(/^tratamiento\s+(de\s+)?/, '').trim();
  if (/^periodontal\b/.test(limpio)) return 'periodoncia' + limpio.slice('periodontal'.length);
  return limpio || 'salud de encías';
}

// ------------------------------------------------------------ Textos (mismos que las plantillas de Meta)
const yo = () => `Soy ${config.nombreAsistente}, la asistente virtual del Dr. Adolfo Montenegro.`;
export const TEXTOS = {
  agenda: (nombre, dia, hora) =>
    `Hola ${nombre}, ¿cómo estás? ${yo()}\nTengo la misión de agendarte: te reservamos el ${dia} a las ${hora} para seguir con tu tratamiento.\n¿Puedes asistir?`,
  recaptura: (nombre, tratamiento) =>
    `Hola ${nombre}, ¿cómo estás? 👋 Te escribe ${config.nombreAsistente}, asistente virtual del Dr. Adolfo Montenegro.\nQuería saber si pudiste pensar en tu tratamiento de ${tratamiento} y si tomaste alguna decisión.\n¿Te animas a empezar o lo dejamos para más adelante? 😊`,
  recapturaPerio: (nombre) =>
    `Hola ${nombre}, ¿cómo estás? 👋 Te escribe ${config.nombreAsistente}, asistente virtual del Dr. Adolfo Montenegro.\nQuería saber si pudiste pensar en tu tratamiento de encías. Lo complejo de la periodontitis es que avanza sin doler y los dientes se van soltando.\n¿Te animas a empezar o lo dejamos para más adelante? 😊`,
  recapturaAntigua: (nombre, tratamiento) =>
    `Hola ${nombre}, ¿cómo estás? ${yo()}\nTengo la misión de ayudarte a comenzar tu tratamiento de ${tratamiento} 🦷\n¿Te busco una hora?`,
  primera: (nombre) =>
    `Hola ${nombre}, ¿cómo estás? ${yo()}\nQuedó pendiente tu primera consulta para revisar tus encías.\n¿Te ayudo a buscar una hora que te acomode?`,
  control: (nombre) =>
    `Hola ${nombre}, ¿cómo estás? ${yo()}\nTengo la misión de agendarte tu control de encías 🦷\n¿Te busco una hora?`,
  confirmada: (nombre, dia, hora) =>
    `Listo ${nombre}, tu hora quedó confirmada:\n${dia} a las ${hora}\n7 Norte 645, of. 906, Viña del Mar.`,
};

const PLANTILLA = { agenda: () => config.tplOrdenAgenda, recaptura: () => config.tplRecaptura, control: () => config.tplControl, primera: () => config.tplPrimera };

/** Le escribe al paciente: texto libre si la ventana de 24 h está abierta, si no, la plantilla aprobada. */
async function escribirOrden(orden) {
  const tel = orden.telefono;
  const p = getPaciente(tel);
  const nombre = primerNombre(p || {}) || (getContacto(tel).nombre_whatsapp || '').split(' ')[0] || 'hola';
  // Invitar a comenzar: si es un tratamiento de encías va el mensaje que explica la periodontitis
  const perio = orden.tipo === 'recaptura' && esPerio(p);
  const params =
    orden.tipo === 'agenda' ? [nombre, diaCorto(orden.fecha), orden.hora] : orden.tipo === 'recaptura' && !perio ? [nombre, tratamientoCorto(p)] : [nombre];
  const texto = perio ? TEXTOS.recapturaPerio(nombre) : TEXTOS[orden.tipo](...params);
  const c = getContacto(tel);
  if (ventanaAbierta(c.ultimo_entrante)) return enviar(tel, texto);
  const plantilla = perio ? config.tplRecapturaPerio : PLANTILLA[orden.tipo]();
  if (!plantilla) throw new Error(`Falta la plantilla de ${orden.tipo} (variable TEMPLATE_…)`);
  try {
    return await enviarPlantillaRegistrada(tel, plantilla, params, texto);
  } catch (e) {
    // Mientras Meta no apruebe la plantilla nueva, sale la antigua (ya aprobada)
    if (orden.tipo !== 'recaptura' || !config.tplRecapturaAntigua || plantilla === config.tplRecapturaAntigua || !/132001|template|plantilla/i.test(e.message)) throw e;
    const viejos = [nombre, perio ? 'periodoncia' : tratamientoCorto(p)];
    return enviarPlantillaRegistrada(tel, config.tplRecapturaAntigua, viejos, TEXTOS.recapturaAntigua(...viejos));
  }
}

// ------------------------------------------------------------------ Proponer
function descartarPropuestas() {
  for (const o of ordenesPropuestas()) updateOrden(o.id, { estado: 'descartada' });
}

async function sesion() {
  const t = await web.tratamiento(config.tratamientoSesion);
  if (!t) throw new Error(`El tratamiento "${config.tratamientoSesion}" no está activo en la web Albar.`);
  return t;
}

/**
 * Propone horas para agendar a varios pacientes.
 * pedidos: [{ telefono, fecha?, hora? }]: los que traen fecha y hora se respetan; el resto se arma en bloque.
 */
export async function proponerAgenda(pedidos, { desde = '' } = {}) {
  const t = await sesion();
  const { libres, reservas } = await datosDeAgenda(t.id, { desde, dias: 7 });
  const sueltos = pedidos.filter((x) => !(x.fecha && x.hora));
  const fijos = pedidos.filter((x) => x.fecha && x.hora);
  const problemas = [];

  // Los que pidió a una hora específica: se valida que esté libre
  const tomadas = [];
  for (const f of fijos) {
    let horasDia = libres.find((d) => d.fecha === f.fecha)?.horas;
    if (!horasDia) {
      const [dia] = await web.horas(t.id, { profesionalId: config.profesionalId, desde: f.fecha, dias: 1 });
      horasDia = dia?.fecha === f.fecha ? dia.horas : [];
    }
    if (!horasDia.includes(f.hora)) problemas.push(`${quien(f.telefono)}: ${diaCorto(f.fecha)} a las ${f.hora} no está libre.`);
    else tomadas.push(f);
  }

  // Lo ya elegido cuenta como agendado para armar el bloque del resto
  const reservasMas = [
    ...reservas,
    ...tomadas.map((f) => ({ fecha: f.fecha, inicio: f.hora, fin: sumar(f.hora, t.duracionMin), estado: 'confirmada', profesionalId: config.profesionalId })),
  ];
  const libresMenos = libres.map((d) => ({
    fecha: d.fecha,
    horas: d.horas.filter((h) => !tomadas.some((f) => f.fecha === d.fecha && choca(h, f.hora, t.duracionMin))),
  }));
  const bloque = bloqueParaVarios(libresMenos, reservasMas, t.duracionMin, sueltos.length);
  if (bloque.length < sueltos.length) problemas.push(`No hay horas libres para ${sueltos.length - bloque.length} paciente(s) en los próximos 7 días con horas.`);

  descartarPropuestas();
  const lote = nuevoLote();
  const ordenes = [
    ...tomadas.map((f) => ({ telefono: f.telefono, fecha: f.fecha, hora: f.hora })),
    ...sueltos.slice(0, bloque.length).map((s, i) => ({ telefono: s.telefono, ...bloque[i] })),
  ].map((x) => crearOrden({ lote, telefono: x.telefono, tipo: 'agenda', fecha: x.fecha, hora: x.hora, estado: 'propuesta' }));

  return { lote, propuesta: textoPropuesta(ordenes, reservasPorDia(reservas)), problemas };
}

/** Propone invitar a comenzar (recaptura) o a control. */
export function proponerInvitacion(tipo, telefonos) {
  if (!['recaptura', 'control', 'primera'].includes(tipo)) throw new Error('El tipo debe ser recaptura, control o primera.');
  descartarPropuestas();
  const lote = nuevoLote();
  const ordenes = [...new Set(telefonos)].map((telefono) => crearOrden({ lote, telefono, tipo, estado: 'propuesta' }));
  return { lote, cantidad: ordenes.length, nombres: ordenes.map((o) => quien(o.telefono)) };
}

function textoPropuesta(ordenes, ocupadasPorDia) {
  const porDia = {};
  for (const o of ordenes) (porDia[o.fecha] ||= []).push(o);
  return Object.keys(porDia)
    .sort()
    .map((f) => {
      const ya = (ocupadasPorDia[f] || []).length;
      const lista = porDia[f].sort((a, b) => a.hora.localeCompare(b.hora)).map((o) => `${quien(o.telefono).split(' ')[0]} ${o.hora}`).join(', ');
      return `${diaCorto(f)}: ${lista}${ya ? ` (ese día ya tienes ${ya} paciente${ya > 1 ? 's' : ''})` : ''}`;
    })
    .join('\n');
}

const sumar = (h, min) => {
  const [a, b] = h.split(':').map(Number);
  const m = a * 60 + b + min;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const choca = (h, otra, dur) => {
  const m = (x) => x.split(':').map(Number).reduce((a, b) => a * 60 + b);
  return Math.abs(m(h) - m(otra)) < dur;
};

// -------------------------------------------------------------------- Enviar
/**
 * Envía un lote ya propuesto. `hastaId`: solo se envían propuestas que ya existían antes del mensaje actual
 * del Dr. Adolfo, para que nadie mande algo que él no alcanzó a ver.
 */
export async function enviarLote(lote, { hastaId } = {}) {
  const ordenes = ordenesDeLote(lote).filter((o) => o.estado === 'propuesta');
  if (!ordenes.length) return { error: 'No hay una propuesta pendiente con ese lote. Vuelve a proponer.' };
  if (hastaId !== undefined && ordenes.some((o) => o.id > hastaId)) {
    return { error: 'Esa propuesta se creó recién: muéstrasela al Dr. Adolfo y espera su sí en un mensaje nuevo.' };
  }
  const resultados = [];
  for (const o of ordenes) {
    const bloqueo = motivoBloqueo(o.telefono);
    if (bloqueo) {
      // No se reserva ni se escribe; la propuesta queda pendiente para mandarla cuando se levante el bloqueo
      resultados.push({ paciente: quien(o.telefono), ok: false, error: `no enviado (${bloqueo})` });
      continue;
    }
    try {
      if (o.tipo === 'agenda') await reservarOrden(o);
      await escribirOrden(getOrden(o.id));
      updateOrden(o.id, { estado: 'enviada' });
      resultados.push({ paciente: quien(o.telefono), ok: true });
    } catch (e) {
      updateOrden(o.id, { estado: 'error', detalle: String(e.message).slice(0, 300) });
      resultados.push({ paciente: quien(o.telefono), ok: false, error: e.message });
    }
  }
  return { enviados: resultados.filter((r) => r.ok).length, fallidos: resultados.filter((r) => !r.ok) };
}

async function reservarOrden(o) {
  const t = await sesion();
  const p = getPaciente(o.telefono);
  const c = getContacto(o.telefono);
  const correo = p?.correo || c.correo || config.correoRespaldo;
  if (!correo) throw new Error('el paciente no tiene correo y no hay CORREO_RESPALDO configurado');
  let r;
  try {
    r = await web.crearReserva({
      treatmentId: t.id,
      professionalId: config.profesionalId,
      date: o.fecha,
      start: o.hora,
      name: p ? nombreCompleto(p) : c.nombre_completo || c.nombre_whatsapp,
      phone: `+${o.telefono}`,
      email: correo,
      rut: p?.rut || c.rut || '',
      note: 'Agendado por orden del Dr. Adolfo (falta que el paciente confirme)',
    });
  } catch (e) {
    if (e.status === 409) throw new Error('esa hora se ocupó');
    throw e;
  }
  const b = r.booking;
  const cita = crearCita({
    telefono: o.telefono, tipo: b.tratamiento, inicio: web.isoDe(b.fecha, b.inicio), fin: web.isoDe(b.fecha, b.fin),
    estado: web.estadoLocal(b), abono: b.abono, web_id: b.id, profesional: b.profesional, confirmacion_enviada: 1,
  });
  updateOrden(o.id, { cita_id: cita.id });
  if (p) updateContacto(o.telefono, { nombre_completo: c.nombre_completo || nombreCompleto(p), correo: c.correo || p.correo, rut: c.rut || p.rut, estado: 'paciente' });
}

// ------------------------------------------------------- Respuesta del paciente
/** El paciente respondió a una orden: si | no | otro_horario. */
export async function responderOrden(telefono, ordenId, respuesta) {
  const o = getOrden(ordenId);
  if (!o || o.telefono !== telefono || !['enviada', 'otro_horario'].includes(o.estado)) return { error: `No hay una orden abierta #${ordenId} para este paciente.` };
  const nombre = quien(telefono);

  if (respuesta === 'si') {
    if (o.tipo === 'primera')
      return { resultado: `Quiere venir: explica qué incluye la primera consulta y su valor, busca horas con tratamiento_id=${config.tratamientoPrimeraConsulta} y ofrécele tres días, uno por línea.` };
    if (o.tipo !== 'agenda') return { resultado: `Quiere agendar: busca horas con tratamiento_id=${config.tratamientoSesion} y ofrécele tres días, uno por línea.` };
    const cita = getCita(o.cita_id);
    if (!cita) return { error: 'No encontré la cita de esta orden. Usa derivar_a_humano.' };
    await web.confirmarAsistencia(cita.web_id);
    updateCita(cita.id, { estado: 'asistencia_confirmada' });
    await confirmarAlPaciente(o, cita);
    return { resultado: 'Confirmado. El mensaje de confirmación ya se envió: no lo repitas. Si quieres, cierra con una línea muy breve o no digas nada más.' };
  }

  if (respuesta === 'no') {
    if (o.tipo === 'agenda' && o.cita_id) {
      const cita = getCita(o.cita_id);
      if (cita?.web_id) await web.cancelar(cita.web_id).catch((e) => console.error('Cancelar orden', e.message));
      if (cita) updateCita(cita.id, { estado: 'cancelada' });
    }
    updateOrden(o.id, { estado: 'no_va' });
    await avisarAdmin(`❌ ${nombre} no va${o.tipo === 'agenda' ? ` (${diaCorto(o.fecha)} ${o.hora}). Liberé la hora.` : ` (invitación ${QUE[o.tipo]}).`}`);
    return { resultado: 'Orden cerrada y el Dr. Adolfo avisado. Despídete en una línea, sin insistir.' };
  }

  if (respuesta === 'otro_horario') {
    updateOrden(o.id, { estado: 'otro_horario' });
    return {
      resultado: `Busca horas con buscar_horas (tratamiento_id=${config.tratamientoSesion}) y ofrécele tres días, uno por línea.` +
        (o.cita_id ? ` Cuando elija, usa reagendar_hora con cita_id=${o.cita_id}.` : ' Cuando elija, usa reservar_hora.'),
    };
  }
  return { error: 'La respuesta debe ser si, no u otro_horario.' };
}

async function confirmarAlPaciente(orden, cita) {
  const dt = DateTime.fromISO(cita.inicio).setZone(ZONA);
  const p = getPaciente(orden.telefono);
  const nombre = primerNombre(p || {}) || (getContacto(orden.telefono).nombre_whatsapp || '').split(' ')[0];
  const texto = TEXTOS.confirmada(nombre, etiquetaDia(dt), dt.toFormat('HH:mm'));
  await enviar(orden.telefono, nombre ? texto : texto.replace('Listo , ', 'Listo, '));
  updateOrden(orden.id, { estado: 'confirmada', fecha: dt.toISODate(), hora: dt.toFormat('HH:mm') });
  await avisarAdmin(`✅ ${quien(orden.telefono)} confirmó: ${etiquetaDia(dt)} ${dt.toFormat('HH:mm')}`);
}

/** Se movió o confirmó una cita que venía de una orden de agenda: la orden queda confirmada. */
export async function citaDeOrdenConfirmada(citaId, { enviarConfirmacion = true } = {}) {
  const o = ordenDeCita(citaId);
  if (!o) return false;
  const cita = getCita(citaId);
  if (enviarConfirmacion) await confirmarAlPaciente(o, cita);
  else {
    const dt = DateTime.fromISO(cita.inicio).setZone(ZONA);
    updateOrden(o.id, { estado: 'confirmada', fecha: dt.toISODate(), hora: dt.toFormat('HH:mm') });
    await avisarAdmin(`✅ ${quien(o.telefono)} confirmó: ${etiquetaDia(dt)} ${dt.toFormat('HH:mm')}`);
  }
  return true;
}

/** El paciente invitado (recaptura o control) reservó una hora: la invitación queda cerrada. */
export async function invitacionAgendada(telefono, cita) {
  const o = ordenesAbiertasDe(telefono).find((x) => x.tipo !== 'agenda');
  if (!o) return false;
  const dt = DateTime.fromISO(cita.inicio).setZone(ZONA);
  updateOrden(o.id, { estado: 'agendada', cita_id: cita.id, fecha: dt.toISODate(), hora: dt.toFormat('HH:mm') });
  await avisarAdmin(`📅 ${quien(telefono)} agendó (invitación ${QUE[o.tipo]}): ${etiquetaDia(dt)} ${dt.toFormat('HH:mm')}`);
  return true;
}

const QUE = { recaptura: 'a comenzar', control: 'a control', primera: 'a primera consulta' };

// --------------------------------------------------------------------- Resumen
export const ESTADOS_ORDEN = {
  propuesta: 'Propuesta (sin enviar)',
  enviada: 'Esperando respuesta',
  otro_horario: 'Pidió otro horario',
  confirmada: 'Confirmó',
  agendada: 'Agendó',
  no_va: 'No va',
  descartada: 'Descartada',
  error: 'No se pudo enviar',
};

export function resumenOrdenes(ordenes) {
  if (!ordenes.length) return 'No hay órdenes en ese período.';
  return ordenes
    .filter((o) => o.estado !== 'descartada')
    .map((o) => {
      const cuando = o.fecha ? ` · ${diaCorto(o.fecha)} ${o.hora || ''}` : '';
      const tipo = { agenda: 'Agenda', recaptura: 'Invitación a comenzar', control: 'Invitación a control', primera: 'Invitación a primera consulta' }[o.tipo];
      return `${quien(o.telefono)} · ${tipo}${cuando} · ${ESTADOS_ORDEN[o.estado] || o.estado}${o.detalle ? ` (${o.detalle})` : ''}`;
    })
    .join('\n');
}
