// Agenda: Google Calendar + cálculo de horas disponibles.
import { google } from 'googleapis';
import { DateTime, Interval } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';

const ZONA = negocio.zonaHoraria;

// ----------------------------------------------------------- Google Calendar
let cal;
function calendar() {
  if (cal) return cal;
  const auth = new google.auth.JWT({
    email: config.googleClientEmail(),
    key: config.googlePrivateKey(),
    scopes: ['https://www.googleapis.com/auth/calendar'],
  });
  cal = google.calendar({ version: 'v3', auth });
  return cal;
}

// En modo prueba (DRY_RUN) la agenda vive en memoria.
const agendaPrueba = new Map();

export async function ocupados(desde, hasta) {
  if (config.dryRun) {
    return [...agendaPrueba.values()]
      .map((e) => ({ start: e.start, end: e.end }))
      .filter((e) => e.end > desde.toISO() && e.start < hasta.toISO());
  }
  const r = await calendar().freebusy.query({
    requestBody: {
      timeMin: desde.toISO(),
      timeMax: hasta.toISO(),
      timeZone: ZONA,
      items: [{ id: config.calendarId() }],
    },
  });
  const cals = r.data.calendars || {};
  const info = cals[config.calendarId()] || Object.values(cals)[0] || {};
  if (info.errors?.length) throw new Error('Google Calendar: ' + JSON.stringify(info.errors));
  return info.busy || [];
}

export async function crearEvento({ titulo, descripcion, inicio, fin, colorId }) {
  if (config.dryRun) {
    const id = 'evt-' + Math.random().toString(36).slice(2, 9);
    agendaPrueba.set(id, { start: inicio, end: fin, titulo });
    console.log('[DRY_RUN → Calendar] crear', titulo, inicio);
    return id;
  }
  const r = await calendar().events.insert({
    calendarId: config.calendarId(),
    requestBody: {
      summary: titulo,
      description: descripcion,
      start: { dateTime: inicio, timeZone: ZONA },
      end: { dateTime: fin, timeZone: ZONA },
      colorId,
    },
  });
  return r.data.id;
}

export async function actualizarEvento(eventId, { titulo, descripcion, inicio, fin, colorId }) {
  if (!eventId) return;
  if (config.dryRun) {
    const e = agendaPrueba.get(eventId);
    if (e) agendaPrueba.set(eventId, { ...e, ...(inicio && { start: inicio }), ...(fin && { end: fin }), ...(titulo && { titulo }) });
    console.log('[DRY_RUN → Calendar] actualizar', eventId, titulo || '', inicio || '');
    return;
  }
  const body = {};
  if (titulo) body.summary = titulo;
  if (descripcion) body.description = descripcion;
  if (inicio) body.start = { dateTime: inicio, timeZone: ZONA };
  if (fin) body.end = { dateTime: fin, timeZone: ZONA };
  if (colorId) body.colorId = colorId;
  await calendar().events.patch({ calendarId: config.calendarId(), eventId, requestBody: body });
}

export async function borrarEvento(eventId) {
  if (!eventId) return;
  if (config.dryRun) {
    agendaPrueba.delete(eventId);
    console.log('[DRY_RUN → Calendar] borrar', eventId);
    return;
  }
  try {
    await calendar().events.delete({ calendarId: config.calendarId(), eventId });
  } catch (e) {
    if (e.code !== 404 && e.code !== 410) throw e;
  }
}

// Colores de Google Calendar: 5 amarillo (pendiente de pago), 10 verde (confirmada), 2 verde claro (asistencia confirmada)
export const COLORES = { pendiente_pago: '5', confirmada: '10', asistencia_confirmada: '2' };

// ---------------------------------------------------------- Horas disponibles
const hm = (dia, hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return dia.set({ hour: h, minute: m, second: 0, millisecond: 0 });
};

/**
 * Calcula las horas a ofrecer. Función pura (sin red) para poder probarla.
 * Reglas de Adolfo:
 *  - nunca el mismo día (mínimo mañana)
 *  - preferir horas pegadas a pacientes ya agendados, para no abrir un día completo por uno solo
 *  - preferir días que ya tienen pacientes
 *  - trabaja mejor de tarde
 */
export function calcularHoras({ ahora, duracionMin, ocupadosLista, desdeFecha, cfg = negocio }) {
  const hoy = ahora.setZone(ZONA).startOf('day');
  let inicio = hoy.plus({ days: cfg.diasMinimoAnticipacion });
  if (desdeFecha) {
    const d = DateTime.fromISO(desdeFecha, { zone: ZONA }).startOf('day');
    if (d.isValid && d > inicio) inicio = d;
  }
  const fin = hoy.plus({ days: cfg.diasHorizonte });
  const colchon = cfg.minutosEntreCitas || 0;

  const ocupadosIv = ocupadosLista
    .map((o) => Interval.fromDateTimes(DateTime.fromISO(o.start).setZone(ZONA), DateTime.fromISO(o.end).setZone(ZONA)))
    .filter((iv) => iv.isValid);

  const dias = [];
  for (let dia = inicio; dia <= fin; dia = dia.plus({ days: 1 })) {
    if (cfg.diasBloqueados.includes(dia.toISODate())) continue;
    const bloques = cfg.horario[dia.weekday] || [];
    if (!bloques.length) continue;

    const ocupadosDia = ocupadosIv.filter((iv) => iv.start.hasSame(dia, 'day') || iv.end.hasSame(dia, 'day'));
    const candidatos = [];

    for (const [a, b] of bloques) {
      const ini = hm(dia, a);
      const ter = hm(dia, b);
      // Inicios posibles: cada media hora + justo al terminar/antes de empezar una cita existente
      const inicios = new Set();
      for (let t = ini; t.plus({ minutes: duracionMin }) <= ter; t = t.plus({ minutes: 30 })) inicios.add(t.toMillis());
      for (const iv of ocupadosDia) {
        inicios.add(iv.end.plus({ minutes: colchon }).toMillis());
        inicios.add(iv.start.minus({ minutes: colchon + duracionMin }).toMillis());
      }
      for (const ms of inicios) {
        const s = DateTime.fromMillis(ms, { zone: ZONA });
        const e = s.plus({ minutes: duracionMin });
        if (s < ini || e > ter) continue;
        const slot = Interval.fromDateTimes(s, e);
        const choca = ocupadosDia.some((iv) =>
          Interval.fromDateTimes(iv.start.minus({ minutes: colchon }), iv.end.plus({ minutes: colchon })).overlaps(slot)
        );
        if (choca) continue;
        const pegada = ocupadosDia.some(
          (iv) =>
            Math.abs(iv.end.plus({ minutes: colchon }).diff(s, 'minutes').minutes) < 1 ||
            Math.abs(iv.start.minus({ minutes: colchon }).diff(e, 'minutes').minutes) < 1
        );
        let puntaje = 0;
        if (pegada) puntaje += 3;
        if (s.hour >= 14) puntaje += 1;
        if (s.minute % 30 === 0) puntaje += 0.2;
        candidatos.push({ inicio: s, fin: e, puntaje, pegada });
      }
    }
    if (!candidatos.length) continue;

    // Elegir las mejores sin que se pisen entre ellas
    candidatos.sort((x, y) => y.puntaje - x.puntaje || x.inicio - y.inicio);
    const elegidas = [];
    for (const c of candidatos) {
      if (elegidas.length >= cfg.maxHorasPorDia) break;
      const iv = Interval.fromDateTimes(c.inicio, c.fin);
      if (elegidas.some((x) => Interval.fromDateTimes(x.inicio, x.fin).overlaps(iv))) continue;
      elegidas.push(c);
    }
    elegidas.sort((x, y) => x.inicio - y.inicio);
    dias.push({ dia, tienePacientes: ocupadosDia.length > 0, horas: elegidas });
  }

  // Preferir días que ya tienen pacientes; después, los más cercanos
  const escogidos = [...dias]
    .sort((x, y) => Number(y.tienePacientes) - Number(x.tienePacientes) || x.dia - y.dia)
    .slice(0, cfg.maxDiasAOfrecer)
    .sort((x, y) => x.dia - y.dia);

  return escogidos.map((d) => ({
    fecha: d.dia.toISODate(),
    etiqueta: etiquetaDia(d.dia),
    horas: d.horas.map((h) => ({ inicio: h.inicio.toISO(), hora: h.inicio.toFormat('HH:mm') })),
  }));
}

export function etiquetaDia(dt) {
  const s = dt.setZone(ZONA).setLocale('es-CL').toFormat("cccc d 'de' LLLL");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function etiquetaFechaHora(iso) {
  const dt = DateTime.fromISO(iso).setZone(ZONA);
  return `${etiquetaDia(dt)}, ${dt.toFormat('HH:mm')}`;
}

export async function horasDisponibles({ duracionMin, desdeFecha }) {
  const ahora = DateTime.now().setZone(ZONA);
  const desde = ahora.startOf('day');
  const hasta = desde.plus({ days: negocio.diasHorizonte + 1 });
  const lista = await ocupados(desde, hasta);
  return calcularHoras({ ahora, duracionMin, ocupadosLista: lista, desdeFecha });
}

// ¿La hora sigue libre justo antes de reservar?
export async function horaLibre(inicioIso, finIso, ignorar = null) {
  const s = DateTime.fromISO(inicioIso).setZone(ZONA);
  const e = DateTime.fromISO(finIso).setZone(ZONA);
  const lista = await ocupados(s.minus({ minutes: 1 }), e.plus({ minutes: 1 }));
  const slot = Interval.fromDateTimes(s, e);
  return !lista
    .filter((o) => !(ignorar && o.start === ignorar.start && o.end === ignorar.end))
    .some((o) => Interval.fromDateTimes(DateTime.fromISO(o.start), DateTime.fromISO(o.end)).overlaps(slot));
}

// ¿La hora está dentro del horario de atención y respeta la anticipación mínima?
export function dentroDeHorario(inicioIso, duracionMin, ahora = DateTime.now()) {
  const s = DateTime.fromISO(inicioIso).setZone(ZONA);
  if (!s.isValid) return 'Fecha inválida.';
  const e = s.plus({ minutes: duracionMin });
  const minimo = ahora.setZone(ZONA).startOf('day').plus({ days: negocio.diasMinimoAnticipacion });
  if (s < minimo) return 'No se dan horas para el mismo día; la primera hora posible es desde mañana.';
  if (negocio.diasBloqueados.includes(s.toISODate())) return 'Ese día no hay atención.';
  const bloques = negocio.horario[s.weekday] || [];
  const ok = bloques.some(([a, b]) => s >= hm(s.startOf('day'), a) && e <= hm(s.startOf('day'), b));
  return ok ? null : 'Esa hora está fuera del horario de atención.';
}
