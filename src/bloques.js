// El Dr. Adolfo va a la consulta "en bloque": prefiere horas pegadas a pacientes ya agendados
// y atender seguido, en vez de ir dos veces el mismo día. Aquí se ordenan las horas con ese criterio.
import { DateTime } from 'luxon';
import { negocio } from './negocio.js';
import { config } from './config.js';
import * as web from './web.js';

const aMin = (h) => {
  const [a, b] = String(h).split(':').map(Number);
  return a * 60 + b;
};
const aHora = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const ACTIVAS = new Set(['confirmada', 'pendiente_pago']);

/** Reservas activas del Dr. Adolfo, agrupadas por día: { fecha: [{ini, fin}] } */
export function reservasPorDia(reservas, profesionalId = config.profesionalId) {
  const out = {};
  for (const r of reservas || []) {
    if (!ACTIVAS.has(r.estado)) continue;
    if (profesionalId && profesionalId !== 'any' && r.profesionalId && r.profesionalId !== profesionalId) continue;
    (out[r.fecha] ||= []).push({ ini: aMin(r.inicio), fin: aMin(r.fin) });
  }
  return out;
}

/** ¿Un bloque [ini, ini+dur) queda pegado a una cita ya agendada (justo antes o justo después)? */
export const pegado = (ini, fin, ocupadas = []) => ocupadas.some((o) => o.fin === ini || o.ini === fin);

/**
 * Para ofrecer a un paciente: días ordenados por conveniencia para el Dr. Adolfo
 * (primero los que tienen una hora pegada a otro paciente, después los días en que ya va, después el resto)
 * y, en cada día, hasta `porDia` horas con las pegadas primero.
 */
export function ordenarParaPaciente(dias, reservas, duracion, { porDia = 2, maxDias = 3 } = {}) {
  const ocup = reservasPorDia(reservas);
  const evaluados = dias
    .map((d) => {
      const o = ocup[d.fecha] || [];
      const horas = d.horas
        .map((h) => ({ hora: h, pegada: pegado(aMin(h), aMin(h) + duracion, o) }))
        .sort((a, b) => Number(b.pegada) - Number(a.pegada) || a.hora.localeCompare(b.hora));
      const puntaje = (horas.some((h) => h.pegada) ? 2 : 0) + (o.length ? 1 : 0);
      return { fecha: d.fecha, puntaje, conPacientes: o.length > 0, horas: horas.slice(0, porDia) };
    })
    .filter((d) => d.horas.length);
  return evaluados
    .sort((a, b) => b.puntaje - a.puntaje || a.fecha.localeCompare(b.fecha))
    .slice(0, maxDias);
}

/**
 * Para las órdenes del Dr. Adolfo: horas seguidas para `n` pacientes, ojalá el mismo día y pegadas a lo ya agendado.
 * Devuelve [{ fecha, hora }] en el orden en que se asignan.
 */
export function bloqueParaVarios(dias, reservas, duracion, n) {
  const ocup = reservasPorDia(reservas);
  const libres = Object.fromEntries(dias.map((d) => [d.fecha, new Set(d.horas.map(aMin))]));
  const asignadas = [];
  let faltan = n;

  while (faltan > 0) {
    let mejor = null;
    for (const fecha of Object.keys(libres).sort()) {
      const set = libres[fecha];
      const o = ocup[fecha] || [];
      for (const ini of [...set].sort((a, b) => a - b)) {
        let largo = 0;
        while (largo < faltan && set.has(ini + largo * duracion)) largo++;
        if (!largo) continue;
        const fin = ini + largo * duracion;
        // Más pacientes seguidos > pegado a lo agendado > día en que ya va > fecha más próxima > más temprano
        const p = [largo, pegado(ini, fin, o) ? 1 : 0, o.length ? 1 : 0];
        const mejora =
          !mejor ||
          p[0] > mejor.p[0] ||
          (p[0] === mejor.p[0] && (p[1] > mejor.p[1] || (p[1] === mejor.p[1] && p[2] > mejor.p[2])));
        if (mejora) mejor = { fecha, ini, largo, p };
      }
    }
    if (!mejor) break; // no quedan horas
    for (let i = 0; i < mejor.largo; i++) {
      const m = mejor.ini + i * duracion;
      asignadas.push({ fecha: mejor.fecha, hora: aHora(m) });
      libres[mejor.fecha].delete(m);
      (ocup[mejor.fecha] ||= []).push({ ini: m, fin: m + duracion });
    }
    // Las horas que se pisan con lo recién asignado ya no sirven
    for (const m of [...libres[mejor.fecha]]) {
      if (m > mejor.ini - duracion && m < mejor.ini + mejor.largo * duracion) libres[mejor.fecha].delete(m);
    }
    faltan -= mejor.largo;
  }
  return asignadas;
}

/** Trae horas libres y la agenda de la web para los próximos días. */
// Para el mismo día solo sirven horas con al menos 2 h de aviso (para que el paciente alcance a llegar)
export function conAviso(dias, ahora = DateTime.now().setZone(negocio.zonaHoraria), horasAviso = negocio.horasAvisoMismoDia ?? 2) {
  const hoy = ahora.toISODate();
  const limite = ahora.plus({ hours: horasAviso }).toFormat('HH:mm');
  return dias
    .filter((d) => d.fecha >= hoy)
    .map((d) => (d.fecha === hoy ? { ...d, horas: d.horas.filter((h) => h >= limite) } : d))
    .filter((d) => d.horas.length);
}

export async function datosDeAgenda(tratamientoId, { desde = '', dias = 7 } = {}) {
  const libres = conAviso(await web.horas(tratamientoId, { profesionalId: config.profesionalId, desde, dias }));
  if (!libres.length) return { libres, reservas: [] };
  const reservas = await web.agenda(libres[0].fecha, libres[libres.length - 1].fecha);
  return { libres, reservas };
}
