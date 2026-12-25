// Control del Dr. Adolfo: modo prueba (encendido por defecto) y pausa general.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.WHATSAPP_VERIFY_TOKEN = 'token';
process.env.ADMIN_PHONES = '56987423993';
delete process.env.MODO_PRUEBA; // por defecto: modo prueba encendido

const { enviarTexto } = await import('../src/whatsapp.js');
const { comandoAdmin } = await import('../src/admin.js');
const control = await import('../src/control.js');
const { crearApp } = await import('../src/index.js');
const db = await import('../src/db.js');
const { avisosSinRespuesta } = await import('../src/programador.js');
const { DateTime } = await import('luxon');

const ADMIN = '56987423993';
const AMIGO = '56911112222';
const LEAD = '56933334444';

const salidas = [];
const avisos = [];
console.log = (...a) => {
  if (a[0] === '[AVISO ADMIN]') avisos.push(String(a[1]));
  else if (a[0] === '[DRY_RUN → WhatsApp]') salidas.push(JSON.parse(a[1]));
};
console.warn = () => {};
const ultimaRespuestaAdmin = () => salidas.filter((s) => s.to === ADMIN).at(-1)?.text?.body || '';

test('modo prueba viene encendido: solo el Dr. Adolfo y los autorizados', async () => {
  assert.equal(control.modoPrueba(), true);
  assert.equal(control.puedeHablarCon(ADMIN), true);
  assert.equal(control.puedeHablarCon(LEAD), false);
  await assert.rejects(() => enviarTexto(LEAD, 'hola'), /modo prueba/);

  await comandoAdmin(ADMIN, 'prueba 911112222');
  assert.match(ultimaRespuestaAdmin(), /\+56911112222 autorizado/);
  assert.equal(control.puedeHablarCon(AMIGO), true);
  await enviarTexto(AMIGO, 'hola'); // no lanza

  await comandoAdmin(ADMIN, 'quitar 56911112222');
  assert.equal(control.puedeHablarCon(AMIGO), false);
  await comandoAdmin(ADMIN, 'prueba 56911112222');
});

test('pausa todo frena incluso a los autorizados; activa todo la vuelve a prender', async () => {
  await comandoAdmin(ADMIN, 'pausa todo');
  assert.match(ultimaRespuestaAdmin(), /no le escribe a nadie/);
  assert.equal(control.puedeHablarCon(AMIGO), false);
  assert.equal(control.puedeHablarCon(ADMIN), true);
  await comandoAdmin(ADMIN, 'estado');
  assert.match(ultimaRespuestaAdmin(), /Pausa general: ACTIVADA/);

  await comandoAdmin(ADMIN, 'activa todo');
  assert.equal(control.puedeHablarCon(AMIGO), true);
  assert.equal(control.puedeHablarCon(LEAD), false); // sigue en modo prueba
});

test('si escribe alguien no autorizado, Mariana no responde y avisa al Dr. Adolfo (una vez cada 6 h)', async () => {
  const servidor = crearApp().listen(0);
  const url = `http://127.0.0.1:${servidor.address().port}/webhook`;
  const llega = (id, texto) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entry: [{ changes: [{ field: 'messages', value: {
          contacts: [{ wa_id: LEAD, profile: { name: 'Lead Instagram' } }],
          messages: [{ id, from: LEAD, type: 'text', text: { body: texto } }],
        } }] }],
      }),
    });
  try {
    const antes = salidas.length;
    await llega('w1', 'Hola, quiero una evaluación');
    await llega('w2', '¿Tienen hora esta semana?');
    await new Promise((r) => setTimeout(r, 300));
    const avisosLead = avisos.filter((a) => a.includes(LEAD));
    assert.equal(avisosLead.length, 1);
    assert.match(avisosLead[0], /modo prueba/);
    assert.match(avisosLead[0], /prueba 56933334444/);
    assert.equal(salidas.slice(antes).filter((s) => s.to === LEAD).length, 0); // al lead no le salió nada
    assert.match(db.getHistorial(LEAD, 10).map((m) => m.texto).join('\n'), /quiero una evaluación/); // pero queda en el historial
  } finally {
    servidor.close();
  }
});

test('prueba off: Mariana habla con todos', async () => {
  await comandoAdmin(ADMIN, 'prueba off');
  assert.match(ultimaRespuestaAdmin(), /Modo prueba: apagado/);
  assert.equal(control.puedeHablarCon(LEAD), true);
});

test('si un paciente lleva 30 min sin respuesta, avisa al Dr. Adolfo una sola vez', async () => {
  const TEL = '56977778888';
  const d = db.getDb();
  d.prepare("INSERT INTO mensajes (telefono, rol, texto, creado) VALUES (?, 'assistant', 'Tengo estas horas…', datetime('now','-50 minutes'))").run(TEL);
  d.prepare("INSERT INTO mensajes (telefono, rol, texto, creado) VALUES (?, 'user', '¿y tienen estacionamiento?', datetime('now','-40 minutes'))").run(TEL);
  d.prepare("INSERT INTO mensajes (telefono, rol, texto, creado) VALUES ('56900001111', 'user', 'recién escribo', datetime('now','-5 minutes'))").run();
  const mediodia = DateTime.now().setZone('America/Santiago').set({ hour: 12 });
  const antes = avisos.length;
  await avisosSinRespuesta(mediodia);
  await avisosSinRespuesta(mediodia);
  const nuevos = avisos.slice(antes);
  assert.equal(nuevos.length, 1);
  assert.match(nuevos[0], /56977778888 lleva más de 30 min sin respuesta[\s\S]*estacionamiento/);
});

test('horas para el mismo día solo con 2 h de aviso', async () => {
  const { conAviso } = await import('../src/bloques.js');
  const ahora = DateTime.fromISO('2027-01-06T13:10', { zone: 'America/Santiago' });
  const r = conAviso([
    { fecha: '2027-01-05', horas: ['10:00'] },
    { fecha: '2027-01-06', horas: ['14:00', '15:00', '15:10', '18:00'] },
    { fecha: '2027-01-07', horas: ['09:00'] },
  ], ahora);
  assert.deepEqual(r, [{ fecha: '2027-01-06', horas: ['15:10', '18:00'] }, { fecha: '2027-01-07', horas: ['09:00'] }]);
});

test('si Meta no entrega un mensaje (ej. falta de pago), avisa al Dr. y marca la orden con error', async () => {
  const { parsearWebhook } = await import('../src/whatsapp.js');
  const evs = parsearWebhook({ entry: [{ changes: [{ field: 'messages', value: { statuses: [
    { id: 'wamid.X1', status: 'failed', recipient_id: '56959196839', errors: [{ code: 131042, title: 'Business eligibility payment issue' }] },
    { id: 'wamid.X2', status: 'delivered', recipient_id: '56959196839' },
  ] } }] }] });
  assert.equal(evs.length, 1);
  assert.deepEqual([evs[0].tipo, evs[0].codigo], ['fallo', 131042]);
  const db = await import('../src/db.js');
  const o = db.crearOrden({ lote: 'L-fallo', tipo: 'primera', telefono: '56959196839', estado: 'enviada' });
  const servidor = crearApp().listen(0);
  try {
    await fetch(`http://127.0.0.1:${servidor.address().port}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.X1', status: 'failed', recipient_id: '56959196839', errors: [{ code: 131042 }] }] } }] }] }) });
    await new Promise((r) => setTimeout(r, 150));
    const orden = db.getDb().prepare('SELECT * FROM ordenes WHERE id = ?').get(o.id);
    assert.equal(orden.estado, 'error');
    assert.match(orden.detalle, /método de pago/);
    assert.ok(avisos.some((a) => /No le llegó el WhatsApp[\s\S]*método de pago/.test(a)));
  } finally {
    servidor.close();
  }
});
