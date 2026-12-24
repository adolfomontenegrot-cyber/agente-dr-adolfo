// Control del Dr. Adolfo sobre a quién le puede escribir Mariana.
// - Pausa general: Mariana no le escribe a nadie (solo al Dr. Adolfo).
// - Modo prueba: Mariana solo habla con los números autorizados. Viene ENCENDIDO hasta que el Dr. escriba "prueba off"
//   (o MODO_PRUEBA=off en Railway).
import { config } from './config.js';
import { getAjuste, setAjuste } from './db.js';
import { soloDigitos } from './util.js';

export function normalizarTel(arg) {
  if (/ig:/i.test(String(arg))) return 'ig:' + soloDigitos(arg);
  let t = soloDigitos(arg);
  if (t.length === 9 && t.startsWith('9')) t = '56' + t; // permite escribir 912345678
  return t;
}

export const pausaGeneral = () => getAjuste('pausa_general') === '1';
export const setPausaGeneral = (on) => setAjuste('pausa_general', on ? '1' : '0');

export function modoPrueba() {
  const v = getAjuste('modo_prueba');
  if (v !== null) return v === '1';
  return String(process.env.MODO_PRUEBA || 'on').toLowerCase() !== 'off';
}
export const setModoPrueba = (on) => setAjuste('modo_prueba', on ? '1' : '0');

export function numerosPrueba() {
  try {
    return JSON.parse(getAjuste('prueba_numeros') || '[]');
  } catch {
    return [];
  }
}
export function autorizarPrueba(tel) {
  const lista = new Set(numerosPrueba());
  lista.add(tel);
  setAjuste('prueba_numeros', JSON.stringify([...lista]));
}
export function quitarPrueba(tel) {
  setAjuste('prueba_numeros', JSON.stringify(numerosPrueba().filter((t) => t !== tel)));
}

/** null si Mariana puede escribirle a ese número; si no, el motivo ('pausa general' | 'modo prueba'). */
export function motivoBloqueo(telefono) {
  const tel = String(telefono).startsWith('ig:') ? String(telefono) : soloDigitos(telefono);
  if (config.adminPhones.includes(tel)) return null; // al Dr. Adolfo siempre
  if (pausaGeneral()) return 'pausa general';
  if (modoPrueba() && !numerosPrueba().includes(tel)) return 'modo prueba';
  return null;
}
export const puedeHablarCon = (telefono) => !motivoBloqueo(telefono);

export function resumenControl() {
  const lineas = [];
  lineas.push(pausaGeneral() ? '⏸️ Pausa general: ACTIVADA (Mariana no le escribe a nadie)' : '▶️ Pausa general: desactivada');
  if (modoPrueba()) {
    const n = numerosPrueba();
    lineas.push(`🧪 Modo prueba: ENCENDIDO. Solo habla con: ${n.length ? n.map((t) => (t.startsWith('ig:') ? t : '+' + t)).join(', ') : '(nadie todavía)'}`);
  } else {
    lineas.push('🧪 Modo prueba: apagado (habla con todos)');
  }
  return lineas.join('\n');
}
