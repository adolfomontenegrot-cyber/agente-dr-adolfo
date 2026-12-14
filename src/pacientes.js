// Pacientes del Dr. Adolfo. La lista vive en la web Albar (Pacientes → Cargar desde Excel, con Estado y Tratamientos);
// el agente guarda una copia para reconocer al instante por celular a quién le escribe, y la refresca seguido.
import { reemplazarPacientes } from './db.js';
import * as web from './web.js';
import { normalizarRut, correoValido } from './util.js';

export const ESTADOS = {
  en_tratamiento: 'En tratamiento',
  presupuesto_pendiente: 'Presupuesto sin iniciar',
  evaluado: 'Evaluado, sin presupuesto',
  sin_plan: 'Sin plan activo',
  no_asistio: 'No llegó a su evaluación',
};

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "En tratamiento (pagó)", "presupuesto_pendiente", "Presupuesto entregado, no aceptó"… → código. null si viene vacío. */
export function estadoDe(texto) {
  const t = norm(texto);
  if (!t) return null;
  if (ESTADOS[t.replace(/ /g, '_')]) return t.replace(/ /g, '_');
  if (/no (llego|asist)/.test(t)) return 'no_asistio';
  if (t.includes('tratamiento') && !t.includes('sin')) return 'en_tratamiento';
  if (t.includes('presupuesto') && !t.includes('sin presupuesto')) return 'presupuesto_pendiente';
  if (t.includes('evaluado')) return 'evaluado';
  return 'sin_plan';
}

/** Pacientes de la web → formato local. Se saltan los sin celular válido y los celulares repetidos (queda el primero). */
export function desdeWeb(lista) {
  const vistos = new Set();
  const out = [];
  for (const p of lista || []) {
    const tel = web.telefonoWa(p.telefono);
    if (!/^569\d{8}$/.test(tel) || vistos.has(tel)) continue;
    vistos.add(tel);
    out.push({
      telefono: tel,
      nombre: String(p.nombre || '').trim() || 'Paciente',
      apellidos: String(p.apellidos || '').trim() || null,
      rut: normalizarRut(p.rut) || null,
      correo: correoValido(p.correo) ? String(p.correo).trim().toLowerCase() : null,
      nacimiento: /^\d{4}-\d{2}-\d{2}$/.test(p.nacimiento || '') ? p.nacimiento : null,
      estado: estadoDe(p.estado),
      tratamientos: String(p.tratamientos || '').trim() || null,
      presupuesto: Number(p.presupuesto) || 0,
      pagado: Number(p.pagado) || 0,
      ultima_atencion: null,
      plan_generado: p.planGenerado || null,
    });
  }
  return out;
}

let ultimaSync = 0;
let enCurso = null;

/** Trae la lista de la web Albar. `siPasaron`: no vuelve a pedirla si se trajo hace menos de esos milisegundos. */
export async function sincronizarPacientes({ siPasaron = 0 } = {}) {
  if (Date.now() - ultimaSync < siPasaron) return null;
  enCurso ??= (async () => {
    try {
      const n = reemplazarPacientes(desdeWeb(await web.pacientes()));
      ultimaSync = Date.now();
      return n;
    } finally {
      enCurso = null;
    }
  })();
  return enCurso;
}

export const nombreCompleto = (p) => [p.nombre, p.apellidos].filter(Boolean).join(' ');
export const primerNombre = (p) => String(p.nombre || '').trim().split(/\s+/)[0] || '';
