import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

let db;

export function getDb() {
  if (db) return db;
  const file = process.env.DB_FILE || path.join(config.dataDir, 'albar.sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS contactos (
      telefono TEXT PRIMARY KEY,
      nombre_whatsapp TEXT,
      nombre_completo TEXT,
      rut TEXT,
      fecha_nacimiento TEXT,
      correo TEXT,
      origen TEXT,              -- JSON del anuncio de Meta si llegó por uno
      motivo TEXT,
      sintomas TEXT,
      calificacion TEXT,        -- caliente | tibio | frio
      notas TEXT,
      estado TEXT DEFAULT 'nuevo', -- nuevo | conversando | agendado | paciente | perdido
      bot_activo INTEGER DEFAULT 1,
      pausado_hasta TEXT,
      ultimo_entrante TEXT,
      ultimo_saliente TEXT,
      seguimientos_enviados INTEGER DEFAULT 0,
      ultimos_horarios TEXT,
      creado TEXT DEFAULT (datetime('now')),
      actualizado TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS mensajes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telefono TEXT NOT NULL,
      rol TEXT NOT NULL,        -- user | assistant
      texto TEXT NOT NULL,
      creado TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mensajes_tel ON mensajes(telefono, id);
    CREATE TABLE IF NOT EXISTS citas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telefono TEXT NOT NULL,
      tipo TEXT NOT NULL,
      inicio TEXT NOT NULL,     -- ISO con zona horaria
      fin TEXT NOT NULL,
      estado TEXT NOT NULL,     -- pendiente_pago | confirmada | asistencia_confirmada | cancelada | liberada
      event_id TEXT,
      abono INTEGER DEFAULT 0,
      comprobante TEXT,
      pago_verificado INTEGER DEFAULT 0,
      recordatorio_enviado INTEGER DEFAULT 0,
      aviso_pago_enviado INTEGER DEFAULT 0,
      confirmacion_enviada INTEGER DEFAULT 0,
      creado TEXT DEFAULT (datetime('now')),
      actualizado TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_citas_tel ON citas(telefono);
    CREATE TABLE IF NOT EXISTS procesados (
      wa_id TEXT PRIMARY KEY,
      creado TEXT DEFAULT (datetime('now'))
    );
  `);
  // Columnas agregadas después (bases ya creadas se actualizan solas)
  const agregar = (tabla, col, tipo) => {
    const cols = db.prepare(`PRAGMA table_info(${tabla})`).all().map((c) => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${tipo}`);
  };
  agregar('citas', 'web_id', 'TEXT');
  agregar('citas', 'pay_url', 'TEXT');
  agregar('citas', 'profesional', 'TEXT');
  agregar('contactos', 'hora_elegida', 'TEXT');
  agregar('citas', 'recordatorios', "TEXT DEFAULT ''"); // claves de recordatorios ya enviados (2d,1d,hoy,sin_conf)
  agregar('contactos', 'wa', 'TEXT'); // contacto de Instagram: su número de WhatsApp
  agregar('contactos', 'ig', 'TEXT'); // contacto de WhatsApp: su clave de Instagram (ig:…), si llegó por ahí
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_citas_web ON citas(web_id) WHERE web_id IS NOT NULL');
  db.exec(`
    -- Pacientes del Dr. Adolfo (se cargan desde el CSV exportado de Dentalink)
    CREATE TABLE IF NOT EXISTS pacientes (
      telefono TEXT PRIMARY KEY,      -- 569XXXXXXXX
      nombre TEXT NOT NULL,
      apellidos TEXT,
      rut TEXT,
      correo TEXT,
      nacimiento TEXT,
      estado TEXT,                    -- en_tratamiento | presupuesto_pendiente | evaluado | sin_plan
      tratamientos TEXT,
      presupuesto INTEGER DEFAULT 0,
      pagado INTEGER DEFAULT 0,
      ultima_atencion TEXT,
      plan_generado TEXT,
      cargado TEXT DEFAULT (datetime('now'))
    );
    -- Órdenes: lo que el Dr. Adolfo pide (agendar a alguien, invitar a comenzar o a control) y cómo va
    CREATE TABLE IF NOT EXISTS ordenes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lote TEXT NOT NULL,             -- agrupa lo que se pidió junto
      telefono TEXT NOT NULL,
      tipo TEXT NOT NULL,             -- agenda | recaptura | control
      fecha TEXT,                     -- AAAA-MM-DD (solo agenda)
      hora TEXT,                      -- HH:MM (solo agenda)
      cita_id INTEGER,
      estado TEXT NOT NULL,           -- propuesta | enviada | confirmada | otro_horario | no_va | agendada | descartada | error
      detalle TEXT,
      creado TEXT DEFAULT (datetime('now')),
      actualizado TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ordenes_tel ON ordenes(telefono);
    -- Ajustes que el Dr. Adolfo cambia desde WhatsApp (pausa general, modo prueba)
    CREATE TABLE IF NOT EXISTS ajustes (
      clave TEXT PRIMARY KEY,
      valor TEXT
    );
  `);
  return db;
}

// --------------------------------------------------------------- Pacientes
const CAMPOS_PACIENTE = ['telefono', 'nombre', 'apellidos', 'rut', 'correo', 'nacimiento', 'estado', 'tratamientos', 'presupuesto', 'pagado', 'ultima_atencion', 'plan_generado'];

/** Carga o actualiza pacientes (por teléfono). Devuelve cuántos quedaron nuevos y actualizados. */
export function guardarPacientes(lista) {
  const d = getDb();
  const existe = d.prepare('SELECT 1 FROM pacientes WHERE telefono = ?');
  const upsert = d.prepare(
    `INSERT INTO pacientes (${CAMPOS_PACIENTE.join(', ')}) VALUES (${CAMPOS_PACIENTE.map((c) => '@' + c).join(', ')})
     ON CONFLICT(telefono) DO UPDATE SET ${CAMPOS_PACIENTE.filter((c) => c !== 'telefono').map((c) => `${c} = excluded.${c}`).join(', ')}, cargado = datetime('now')`
  );
  let nuevos = 0, actualizados = 0;
  d.transaction(() => {
    for (const p of lista) {
      if (existe.get(p.telefono)) actualizados++;
      else nuevos++;
      upsert.run(Object.fromEntries(CAMPOS_PACIENTE.map((c) => [c, p[c] ?? null])));
    }
  })();
  return { nuevos, actualizados };
}

/** Deja la lista igual a la de la web Albar (la fuente es Albar: aquí solo hay una copia). */
export function reemplazarPacientes(lista) {
  const d = getDb();
  const insertar = d.prepare(`INSERT INTO pacientes (${CAMPOS_PACIENTE.join(', ')}) VALUES (${CAMPOS_PACIENTE.map((c) => '@' + c).join(', ')})`);
  d.transaction(() => {
    d.prepare('DELETE FROM pacientes').run();
    for (const p of lista) insertar.run(Object.fromEntries(CAMPOS_PACIENTE.map((c) => [c, p[c] ?? null])));
  })();
  return lista.length;
}

export const getPaciente = (telefono) => getDb().prepare('SELECT * FROM pacientes WHERE telefono = ?').get(telefono);
export const getPacientePorRut = (rut) => getDb().prepare('SELECT * FROM pacientes WHERE rut = ?').get(rut);
export const listPacientes = () => getDb().prepare('SELECT * FROM pacientes ORDER BY apellidos, nombre').all();

/** Busca por nombre y/o apellido (sin importar tildes ni mayúsculas). */
export function buscarPacientesPorNombre(texto) {
  const limpiar = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const palabras = limpiar(texto).split(/\s+/).filter(Boolean);
  if (!palabras.length) return [];
  return listPacientes().filter((p) => {
    const nombre = limpiar(`${p.nombre} ${p.apellidos || ''}`).split(/\s+/);
    return palabras.every((w) => nombre.some((n) => n.startsWith(w)));
  });
}

// ----------------------------------------------------------------- Órdenes
export function crearOrden(o) {
  const r = getDb()
    .prepare(
      `INSERT INTO ordenes (lote, telefono, tipo, fecha, hora, cita_id, estado, detalle)
       VALUES (@lote, @telefono, @tipo, @fecha, @hora, @cita_id, @estado, @detalle)`
    )
    .run({ fecha: null, hora: null, cita_id: null, detalle: null, ...o });
  return getOrden(r.lastInsertRowid);
}

export const getOrden = (id) => getDb().prepare('SELECT * FROM ordenes WHERE id = ?').get(id);

const CAMPOS_ORDEN = new Set(['fecha', 'hora', 'cita_id', 'estado', 'detalle']);
export function updateOrden(id, campos) {
  const keys = Object.keys(campos).filter((k) => CAMPOS_ORDEN.has(k) && campos[k] !== undefined);
  if (!keys.length) return getOrden(id);
  getDb()
    .prepare(`UPDATE ordenes SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, actualizado = datetime('now') WHERE id = @id`)
    .run({ ...Object.fromEntries(keys.map((k) => [k, campos[k]])), id });
  return getOrden(id);
}

export const ordenesDeLote = (lote) => getDb().prepare('SELECT * FROM ordenes WHERE lote = ? ORDER BY fecha, hora, id').all(lote);
export const ordenesRecientes = (dias = 30) =>
  getDb().prepare(`SELECT * FROM ordenes WHERE creado >= datetime('now', ?) ORDER BY id DESC`).all(`-${dias} days`);

/** Órdenes que siguen esperando algo del paciente (las que el agente debe tener en cuenta). */
export const ordenesAbiertasDe = (telefono) =>
  getDb()
    .prepare(`SELECT * FROM ordenes WHERE telefono = ? AND estado IN ('enviada','otro_horario') ORDER BY id DESC`)
    .all(telefono);

export const ordenesPropuestas = () => getDb().prepare(`SELECT * FROM ordenes WHERE estado = 'propuesta' ORDER BY lote, fecha, hora`).all();
export const ordenDeCita = (citaId) =>
  getDb().prepare(`SELECT * FROM ordenes WHERE cita_id = ? AND estado IN ('enviada','otro_horario') ORDER BY id DESC`).get(citaId);

// --------------------------------------------------------------- Contactos
export function getContacto(telefono) {
  const d = getDb();
  let c = d.prepare('SELECT * FROM contactos WHERE telefono = ?').get(telefono);
  if (!c) {
    d.prepare('INSERT INTO contactos (telefono) VALUES (?)').run(telefono);
    c = d.prepare('SELECT * FROM contactos WHERE telefono = ?').get(telefono);
  }
  return c;
}

const CAMPOS_CONTACTO = new Set([
  'nombre_whatsapp', 'nombre_completo', 'rut', 'fecha_nacimiento', 'correo', 'origen', 'motivo',
  'sintomas', 'calificacion', 'notas', 'estado', 'bot_activo', 'pausado_hasta', 'ultimo_entrante',
  'ultimo_saliente', 'seguimientos_enviados', 'ultimos_horarios', 'hora_elegida', 'wa', 'ig',
]);

export function updateContacto(telefono, campos) {
  getContacto(telefono);
  const keys = Object.keys(campos).filter((k) => CAMPOS_CONTACTO.has(k) && campos[k] !== undefined);
  if (!keys.length) return;
  const set = keys.map((k) => `${k} = @${k}`).join(', ');
  getDb()
    .prepare(`UPDATE contactos SET ${set}, actualizado = datetime('now') WHERE telefono = @telefono`)
    .run({ ...Object.fromEntries(keys.map((k) => [k, campos[k]])), telefono });
}

export function listContactos() {
  return getDb().prepare('SELECT * FROM contactos').all();
}

// ---------------------------------------------------------------- Mensajes
export function addMensaje(telefono, rol, texto) {
  getDb().prepare('INSERT INTO mensajes (telefono, rol, texto) VALUES (?, ?, ?)').run(telefono, rol, texto);
}

export function getHistorial(telefono, limite = 40) {
  return getDb()
    .prepare('SELECT rol, texto, creado FROM mensajes WHERE telefono = ? ORDER BY id DESC LIMIT ?')
    .all(telefono, limite)
    .reverse();
}

// ------------------------------------------------------------------- Citas
export function crearCita(c) {
  const r = getDb()
    .prepare(
      `INSERT INTO citas (telefono, tipo, inicio, fin, estado, event_id, abono, web_id, pay_url, profesional, confirmacion_enviada)
       VALUES (@telefono, @tipo, @inicio, @fin, @estado, @event_id, @abono, @web_id, @pay_url, @profesional, @confirmacion_enviada)`
    )
    .run({ event_id: null, abono: 0, web_id: null, pay_url: null, profesional: null, confirmacion_enviada: 0, ...c });
  return getCita(r.lastInsertRowid);
}

export function getCita(id) {
  return getDb().prepare('SELECT * FROM citas WHERE id = ?').get(id);
}

const CAMPOS_CITA = new Set([
  'inicio', 'fin', 'estado', 'event_id', 'comprobante', 'pago_verificado',
  'recordatorio_enviado', 'aviso_pago_enviado', 'confirmacion_enviada', 'pay_url', 'profesional', 'tipo', 'telefono', 'recordatorios',
]);

export function updateCita(id, campos) {
  const keys = Object.keys(campos).filter((k) => CAMPOS_CITA.has(k) && campos[k] !== undefined);
  if (!keys.length) return getCita(id);
  const set = keys.map((k) => `${k} = @${k}`).join(', ');
  getDb()
    .prepare(`UPDATE citas SET ${set}, actualizado = datetime('now') WHERE id = @id`)
    .run({ ...Object.fromEntries(keys.map((k) => [k, campos[k]])), id });
  return getCita(id);
}

export const ESTADOS_ACTIVOS = ['pendiente_pago', 'confirmada', 'asistencia_confirmada'];

export function citasActivasDe(telefono) {
  return getDb()
    .prepare(
      `SELECT * FROM citas WHERE telefono = ? AND estado IN ('pendiente_pago','confirmada','asistencia_confirmada')
       ORDER BY inicio`
    )
    .all(telefono);
}

/** La misma persona por Instagram y por WhatsApp: sus claves vinculadas (incluye la propia). */
export function clavesVinculadas(telefono) {
  const c = getContacto(telefono);
  return [...new Set([telefono, c.wa, c.ig].filter(Boolean))];
}

/** Citas activas de la persona, sin importar si agendó por Instagram o por WhatsApp. */
export function citasActivasVinculadas(telefono) {
  return clavesVinculadas(telefono)
    .flatMap((t) => citasActivasDe(t))
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
}

export function citasActivas() {
  return getDb()
    .prepare(
      `SELECT * FROM citas WHERE estado IN ('pendiente_pago','confirmada','asistencia_confirmada') ORDER BY inicio`
    )
    .all();
}

export function getCitaPorWebId(webId) {
  return getDb().prepare('SELECT * FROM citas WHERE web_id = ?').get(webId);
}

// ------------------------------------------------------ Mensajes duplicados
export function yaProcesado(waId) {
  if (!waId) return false;
  const r = getDb().prepare('INSERT OR IGNORE INTO procesados (wa_id) VALUES (?)').run(waId);
  return r.changes === 0;
}

// ----------------------------------------------------------------- Ajustes
export const getAjuste = (clave) => getDb().prepare('SELECT valor FROM ajustes WHERE clave = ?').get(clave)?.valor ?? null;
export function setAjuste(clave, valor) {
  getDb().prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(clave, valor === null ? null : String(valor));
}
