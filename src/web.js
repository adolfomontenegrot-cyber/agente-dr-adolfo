// Cliente de la API interna de la web Albar (/api/bot/*). Una sola agenda: la de la web.
import { DateTime } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';

const ZONA = negocio.zonaHoraria;

export class ErrorWeb extends Error {
  constructor(mensaje, status, cuerpo) {
    super(mensaje);
    this.status = status;
    this.cuerpo = cuerpo;
  }
}

async function llamar(metodo, ruta, cuerpo) {
  const res = await fetch(`${config.albarWebUrl}/api/bot${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${config.botApiSecret()}`, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(25_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ErrorWeb(data.error || `La web respondió ${res.status}`, res.status, data);
  return data;
}

// ------------------------------------------------------------- Catálogo
let cache = { t: 0, data: null };
export async function catalogo() {
  if (cache.data && Date.now() - cache.t < 10 * 60_000) return cache.data;
  try {
    cache = { t: Date.now(), data: await llamar('GET', '/catalogo') };
  } catch (e) {
    if (!cache.data) throw e;
    console.error('No se pudo refrescar el catálogo, uso el anterior:', e.message);
  }
  return cache.data;
}
export const _catalogoDePrueba = (data) => (cache = { t: Date.now(), data });

export async function tratamiento(id) {
  const c = await catalogo();
  return c.tratamientos.find((t) => t.id === id) || null;
}

// --------------------------------------------------------------- Agenda
export const horas = (tratamientoId, { profesionalId, desde, dias = 3 } = {}) =>
  llamar(
    'GET',
    `/horas?${new URLSearchParams({ t: tratamientoId, p: profesionalId || 'any', desde: desde || '', dias: String(dias) })}`
  ).then((r) => r.dias);

export const crearReserva = (datos) => llamar('POST', '/reservas', datos);
export const verReserva = (id) => llamar('GET', `/reservas/${encodeURIComponent(id)}`).then((r) => r.booking);
export const linkPago = (id) => llamar('POST', `/reservas/${encodeURIComponent(id)}/pago`);
export const confirmarAsistencia = (id) => llamar('POST', `/reservas/${encodeURIComponent(id)}/asistencia`);
export const reagendar = (id, date, start) => llamar('POST', `/reservas/${encodeURIComponent(id)}/reagendar`, { date, start });
export const cancelar = (id) => llamar('POST', `/reservas/${encodeURIComponent(id)}/cancelar`);
export const pacientes = () => llamar('GET', '/pacientes').then((r) => r.pacientes);
export const agenda = (desde, hasta) =>
  llamar('GET', `/agenda?${new URLSearchParams({ desde, hasta })}`).then((r) => r.reservas);

// ------------------------------------------------------------ Utilidades
/** Fecha y hora de Chile ("2026-12-09", "15:30") → ISO con zona. */
export const isoDe = (fecha, hora) => DateTime.fromISO(`${fecha}T${hora}`, { zone: ZONA }).toISO();

/** Teléfono escrito como sea → 569XXXXXXXX (formato de WhatsApp). */
export function telefonoWa(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('9')) d = '56' + d;
  if (d.length === 8) d = '569' + d;
  return d;
}

/** Estado de la web → estado local del bot. */
export function estadoLocal(r) {
  switch (r.estado) {
    case 'confirmada':
      return r.asistenciaConfirmada ? 'asistencia_confirmada' : 'confirmada';
    case 'pendiente_pago':
      return 'pendiente_pago';
    case 'expirada':
      return 'liberada';
    case 'cancelada':
      return 'cancelada';
    case 'no_asiste':
      return 'no_asiste';
    case 'en_espera':
    case 'atendiendose':
    case 'atendida':
      return 'atendida';
    default:
      return r.estado;
  }
}

/** Hasta `max` horas por día, prefiriendo la tarde (Adolfo rinde mejor de tarde). */
export function elegirHoras(lista, max = 3) {
  const tarde = lista.filter((h) => h >= '14:00');
  const manana = lista.filter((h) => h < '14:00');
  const separadas = (arr) => {
    if (arr.length <= max) return arr;
    const paso = arr.length / max;
    return Array.from({ length: max }, (_, i) => arr[Math.floor(i * paso)]);
  };
  const elegidas = tarde.length >= max ? separadas(tarde) : [...tarde, ...separadas(manana).slice(0, max - tarde.length)];
  return elegidas.sort();
}
