// Utilidades chicas: RUT, plata, correos, fechas.
import { DateTime } from 'luxon';

// Valida un RUT chileno (módulo 11) y lo devuelve formateado 12.345.678-9, o null si no es válido.
export function normalizarRut(input) {
  if (!input) return null;
  const limpio = String(input).replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 2) return null;
  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);
  if (!/^\d{6,8}$/.test(cuerpo)) return null;
  let suma = 0;
  let mult = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += Number(cuerpo[i]) * mult;
    mult = mult === 7 ? 2 : mult + 1;
  }
  const r = 11 - (suma % 11);
  const esperado = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  if (dv !== esperado) return null;
  return `${Number(cuerpo).toLocaleString('es-CL')}-${dv}`;
}

export function plata(n) {
  return '$' + Number(n).toLocaleString('es-CL');
}

export function correoValido(c) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(c || '').trim());
}

// Acepta 15/03/1990, 15-03-1990, 1990-03-15. Devuelve AAAA-MM-DD o null.
export function normalizarFechaNacimiento(f) {
  const s = String(f || '').trim();
  const formatos = ['d/M/yyyy', 'd-M-yyyy', 'yyyy-MM-dd', 'd.M.yyyy', 'd/M/yy'];
  for (const fmt of formatos) {
    const dt = DateTime.fromFormat(s, fmt);
    if (dt.isValid && dt.year > 1900 && dt < DateTime.now()) return dt.toISODate();
  }
  return null;
}

export function soloDigitos(s) {
  return String(s || '').replace(/\D/g, '');
}
