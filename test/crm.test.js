// CRM: etapas de los leads de Instagram y WhatsApp y la API que lee el panel de Albar. Datos sintéticos.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.ADMIN_PHONES = '56987423993';
process.env.BOT_API_SECRET = 'secreto-de-prueba-123456';
process.env.ALBAR_WEB_URL = 'https://web.test/';

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const { listarLeads, conversacion } = await import('../src/crm.js');
const { crearApp } = await import('../src/index.js');
console.log = () => {};

const ahora = DateTime.now();
const habla = (k, t, rol = 'user') => { db.getContacto(k); db.addMensaje(k, rol, t); };

// Nuevo por WhatsApp
habla('56911110001', 'hola');
// Conversando por Instagram, desde un anuncio
db.updateContacto('ig:178400001', { nombre_whatsapp: 'Pía', motivo: 'sangrado de encías', calificacion: 'tibio', origen: JSON.stringify({ headline: 'Encías sanas' }) });
habla('ig:178400001', 'me sangran las encías');
habla('ig:178400001', '¿Te acomoda el martes?', 'assistant');
// Instagram que dejó su WhatsApp y agendó (sin pagar todavía)
db.updateContacto('ig:178400002', { nombre_completo: 'Rocío Paz Vera', wa: '56922220002', motivo: 'evaluación' });
db.updateContacto('56922220002', { ig: 'ig:178400002' });
habla('ig:178400002', 'quiero agendar');
habla('56922220002', 'hola, te escribo por acá ahora');
db.crearCita({ telefono: 'ig:178400002', tipo: 'evaluacion', inicio: ahora.plus({ days: 2 }).toISO(), fin: ahora.plus({ days: 2, hours: 1 }).toISO(), estado: 'pendiente_pago' });
// WhatsApp con hora confirmada
habla('56933330003', 'listo, pagué');
db.crearCita({ telefono: '56933330003', tipo: 'evaluacion', inicio: ahora.plus({ days: 1 }).toISO(), fin: ahora.plus({ days: 1, hours: 1 }).toISO(), estado: 'confirmada' });
// Perdido
db.updateContacto('56944440004', { estado: 'perdido', motivo: 'precio' });
habla('56944440004', 'lo voy a pensar');
// El Dr. no aparece como lead
habla('56987423993', 'agenda');

test('etapas de cada lead, con Instagram y WhatsApp juntos', () => {
  const leads = listarLeads();
  const por = Object.fromEntries(leads.map((l) => [l.clave, l]));
  assert.equal(por['56911110001'].etapa, 'nuevo');
  assert.equal(por['ig:178400001'].etapa, 'conversando');
  assert.equal(por['ig:178400001'].canal, 'instagram');
  assert.equal(por['ig:178400001'].anuncio, 'Encías sanas');
  assert.equal(por['ig:178400002'].etapa, 'agendo');
  assert.equal(por['ig:178400002'].telefono, '56922220002');
  assert.equal(por['ig:178400002'].tambien, 'whatsapp');
  assert.equal(por['ig:178400002'].ultimoMensaje.texto, 'hola, te escribo por acá ahora', 'el último mensaje de cualquiera de sus chats');
  assert.equal(por['56922220002'], undefined, 'su WhatsApp no sale repetido');
  assert.equal(por['56933330003'].etapa, 'confirmado');
  assert.equal(por['56944440004'].etapa, 'perdido');
  assert.equal(por['56987423993'], undefined, 'el Dr. no es un lead');
});

test('la conversación junta los dos chats en orden', () => {
  const m = conversacion('ig:178400002');
  assert.deepEqual(m.map((x) => x.canal), ['instagram', 'whatsapp']);
});

test('API del CRM: protegida con la clave, lista, conversa y pausa a Mariana', async () => {
  const servidor = crearApp().listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/crm`;
  const h = { Authorization: 'Bearer secreto-de-prueba-123456', 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(`${base}/leads`)).status, 401);
    const r = await (await fetch(`${base}/leads?dias=30`, { headers: h })).json();
    assert.ok(r.etapas.some((e) => e.id === 'vino'));
    assert.equal(r.leads.length, 5);
    const c = await (await fetch(`${base}/conversacion?clave=ig:178400001`, { headers: h })).json();
    assert.equal(c.mensajes.length, 2);
    await fetch(`${base}/lead`, { method: 'POST', headers: h, body: JSON.stringify({ clave: 'ig:178400002', marianaActiva: false, notas: 'Llamarla el lunes' }) });
    assert.equal(db.getContacto('ig:178400002').bot_activo, 0);
    assert.equal(db.getContacto('56922220002').bot_activo, 0, 'se calla en sus dos chats');
    assert.equal(db.getContacto('ig:178400002').notas, 'Llamarla el lunes');
    assert.equal((await fetch(`${base}/lead`, { method: 'POST', headers: h, body: JSON.stringify({ clave: '56900000000', perdido: true }) })).status, 400);
  } finally {
    servidor.close();
  }
});

test('el Dr. escribe desde el panel: sale por el último chat, queda como suyo y Mariana se pausa', async () => {
  const servidor = crearApp().listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/crm`;
  const h = { Authorization: 'Bearer secreto-de-prueba-123456', 'Content-Type': 'application/json' };
  try {
    db.updateContacto('ig:178400001', { bot_activo: 1, pausado_hasta: null, ultimo_entrante: new Date(Date.now() - 2 * 3600e3).toISOString() });
    const lead = listarLeads().find((l) => l.clave === 'ig:178400001');
    assert.ok(lead.puedeEscribirHasta, 'se le puede escribir');
    const r = await fetch(`${base}/enviar`, { method: 'POST', headers: h, body: JSON.stringify({ clave: 'ig:178400001', texto: 'Hola Pía, soy el Dr. Adolfo 🙂' }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).canal, 'instagram');
    const ultimo = conversacion('ig:178400001').at(-1);
    assert.equal(ultimo.de, 'doctor');
    assert.equal(ultimo.texto, 'Hola Pía, soy el Dr. Adolfo 🙂');
    assert.equal(db.getContacto('ig:178400001').bot_activo, 0, 'Mariana se pausa');

    // Más de 24 h: Meta no deja escribirle
    db.updateContacto('56944440004', { ultimo_entrante: new Date(Date.now() - 30 * 3600e3).toISOString() });
    const r2 = await fetch(`${base}/enviar`, { method: 'POST', headers: h, body: JSON.stringify({ clave: '56944440004', texto: 'hola' }) });
    assert.equal(r2.status, 400);
    assert.match((await r2.json()).error, /24 h/);
  } finally {
    servidor.close();
  }
});
