// Lista de pacientes del Dr. Adolfo: se carga desde un CSV (exportado de Dentalink y ordenado en Excel).
import { guardarPacientes } from './db.js';
import { telefonoWa } from './web.js';
import { normalizarRut, correoValido } from './util.js';

export const ESTADOS = {
  en_tratamiento: 'En tratamiento',
  presupuesto_pendiente: 'Presupuesto sin iniciar',
  evaluado: 'Evaluado, sin presupuesto',
  sin_plan: 'Sin plan activo',
};

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "En tratamiento (pagó)", "presupuesto_pendiente", "Presupuesto entregado, no aceptó"… → código. */
export function estadoDe(texto) {
  const t = norm(texto);
  if (!t) return null;
  if (ESTADOS[t.replace(/ /g, '_')]) return t.replace(/ /g, '_');
  if (t.includes('tratamiento') && !t.includes('sin')) return 'en_tratamiento';
  if (t.includes('presupuesto') && !t.includes('sin presupuesto')) return 'presupuesto_pendiente';
  if (t.includes('evaluado')) return 'evaluado';
  return 'sin_plan';
}

const COLUMNAS = {
  telefono: /^(celular|telefono|fono|whatsapp|movil)/,
  nombre: /^nombres?$/,
  apellidos: /^apellidos?$/,
  rut: /^(rut|run)/,
  correo: /^(correo|e ?mail|mail)/,
  nacimiento: /nac/,
  estado: /^estado/,
  tratamientos: /^tratamientos?$/,
  presupuesto: /^presupuesto/,
  pagado: /^pagado/,
  ultima_atencion: /^ultima/,
  plan_generado: /^plan/,
};

/** Separa un CSV (; , o tabulación) respetando comillas. */
export function leerCsv(texto) {
  const limpio = String(texto || '').replace(/^﻿/, '');
  const primera = limpio.split(/\r?\n/)[0] || '';
  const sep = [';', '\t', ','].sort((a, b) => primera.split(b).length - primera.split(a).length)[0];
  const filas = [];
  let fila = [], celda = '', comillas = false;
  for (let i = 0; i < limpio.length; i++) {
    const c = limpio[i];
    if (comillas) {
      if (c === '"' && limpio[i + 1] === '"') { celda += '"'; i++; }
      else if (c === '"') comillas = false;
      else celda += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(celda); celda = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && limpio[i + 1] === '\n') i++;
      fila.push(celda); celda = '';
      if (fila.some((x) => x.trim())) filas.push(fila);
      fila = [];
    } else celda += c;
  }
  fila.push(celda);
  if (fila.some((x) => x.trim())) filas.push(fila);
  return filas;
}

const entero = (v) => {
  const n = Number(String(v || '').replace(/[^\d-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** CSV → pacientes listos para guardar, más las filas que no se pudieron usar y por qué. */
export function interpretarCsv(texto) {
  const [cabecera, ...cuerpo] = leerCsv(texto);
  if (!cabecera) return { pacientes: [], saltados: [{ fila: 0, motivo: 'El archivo está vacío.' }] };
  const indice = {};
  cabecera.forEach((h, i) => {
    const n = norm(h);
    for (const [campo, re] of Object.entries(COLUMNAS)) if (indice[campo] === undefined && re.test(n)) indice[campo] = i;
  });
  if (indice.telefono === undefined || indice.nombre === undefined) {
    return { pacientes: [], saltados: [{ fila: 1, motivo: 'Faltan las columnas Celular y Nombre en la primera fila.' }] };
  }
  const val = (fila, campo) => (indice[campo] === undefined ? '' : String(fila[indice[campo]] || '').trim());
  const pacientes = [];
  const saltados = [];
  const vistos = new Set();
  cuerpo.forEach((fila, i) => {
    const n = i + 2;
    const tel = telefonoWa(val(fila, 'telefono'));
    const nombre = val(fila, 'nombre');
    if (!nombre) return saltados.push({ fila: n, motivo: 'sin nombre' });
    if (!/^569\d{8}$/.test(tel)) return saltados.push({ fila: n, motivo: `${nombre}: celular falta o no es válido` });
    if (vistos.has(tel)) return saltados.push({ fila: n, motivo: `${nombre}: el celular ${tel} se repite con otro paciente` });
    vistos.add(tel);
    const correo = val(fila, 'correo');
    pacientes.push({
      telefono: tel,
      nombre,
      apellidos: val(fila, 'apellidos') || null,
      rut: normalizarRut(val(fila, 'rut')) || null,
      correo: correoValido(correo) ? correo.toLowerCase() : null,
      nacimiento: /^\d{4}-\d{2}-\d{2}$/.test(val(fila, 'nacimiento')) ? val(fila, 'nacimiento') : null,
      estado: estadoDe(val(fila, 'estado')),
      tratamientos: val(fila, 'tratamientos') || null,
      presupuesto: entero(val(fila, 'presupuesto')),
      pagado: entero(val(fila, 'pagado')),
      ultima_atencion: val(fila, 'ultima_atencion') || null,
      plan_generado: val(fila, 'plan_generado') || null,
    });
  });
  return { pacientes, saltados };
}

export function importarCsv(texto) {
  const { pacientes, saltados } = interpretarCsv(texto);
  const r = pacientes.length ? guardarPacientes(pacientes) : { nuevos: 0, actualizados: 0 };
  return { ...r, saltados };
}

export const nombreCompleto = (p) => [p.nombre, p.apellidos].filter(Boolean).join(' ');
export const primerNombre = (p) => String(p.nombre || '').trim().split(/\s+/)[0] || '';
