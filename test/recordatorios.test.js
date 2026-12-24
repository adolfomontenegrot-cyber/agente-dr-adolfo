// Recordatorios: 2 días antes, 1 día antes y la mañana del día; si no confirma, avisa o libera la hora.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.ADMIN_PHONES = '56987423993';
process.env.ALBAR_WEB_URL = 'https://web.test/';
process.env.BOT_API_SECRET = 'secreto-de-prueba-123456';

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const { negocio } = await import('../src/negocio.js');
const { recordatorios, sinConfirmar, recordatorioQueToca } = await import('../src/programador.js');
const { comandoAdmin } = await import('../src/admin.js');

const ZONA = 'America/Santiago';
const salidas = [];
const avisos = [];
console.log = (...a) => {
  if (a[0] === '[AVISO ADMIN]') avisos.push(String(a[1]));
  else if (a[0] === '[DRY_RUN → WhatsApp]') salidas.push(JSON.parse(a[1]));
};
console.warn = () => {};
const canceladas = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const m = u.pathname.match(/^\/api\/bot\/reservas\/(.+)\/cancelar$/);
  if (m) canceladas.push(m[1]);
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};

let n = 0;
function nuevaCita({ inicio, estado = 'confirmada', creadaHaceH = 72 }) {
  const tel = `5699000${String(++n).padStart(4, '0')}`;
  db.updateContacto(tel, { nombre_completo: 'Paciente Prueba', ultimo_entrante: new Date().toISOString() });
  const cita = db.crearCita({ telefono: tel, tipo: 'evaluacion', inicio: inicio.toISO(), fin: inicio.plus({ hours: 1 }).toISO(), estado, abono: 0 });
  db.getDb().prepare("UPDATE citas SET creado = datetime('now', ?), web_id = ? WHERE id = ?").run(`-${creadaHaceH} hours`, `web-r${n}`, cita.id);
  return db.getCita(cita.id);
}
const mensajesA = (tel) => salidas.filter((s) => s.to === tel);
const textoDe = (s) => s.text?.body || s.interactive?.body?.text || '';

test('secuencia: 2 días antes → 1 día antes → la mañana del día, con botones mientras no confirme', async () => {
  const lunes9 = DateTime.fromISO('2027-03-01T09:30', { zone: ZONA }); // lunes
  const cita = nuevaCita({ inicio: DateTime.fromISO('2027-03-03T16:00', { zone: ZONA }) }); // miércoles 16:00

  await recordatorios(lunes9); // faltan 54,5 h: todavía no
  assert.equal(mensajesA(cita.telefono).length, 0);

  await recordatorios(DateTime.fromISO('2027-03-01T16:30', { zone: ZONA })); // faltan 47,5 h
  let m = mensajesA(cita.telefono);
  assert.equal(m.length, 1);
  assert.match(textoDe(m[0]), /¿cómo estás\?[\s\S]*Te recuerdo tu evaluación[\s\S]*¿Nos confirmas/);
  assert.deepEqual(m[0].interactive.action.buttons.map((b) => b.reply.id), [`conf_${cita.id}`, `reag_${cita.id}`]);

  await recordatorios(DateTime.fromISO('2027-03-01T18:00', { zone: ZONA }));
  assert.equal(mensajesA(cita.telefono).length, 1, 'no repite el mismo recordatorio');

  await recordatorios(DateTime.fromISO('2027-03-02T16:30', { zone: ZONA })); // faltan 23,5 h
  assert.equal(mensajesA(cita.telefono).length, 2);

  await recordatorios(DateTime.fromISO('2027-03-03T07:30', { zone: ZONA })); // antes de las 8 no escribe
  assert.equal(mensajesA(cita.telefono).length, 2);
  await recordatorios(DateTime.fromISO('2027-03-03T08:05', { zone: ZONA }));
  m = mensajesA(cita.telefono);
  assert.equal(m.length, 3);
  assert.match(textoDe(m[2]), /Hoy tienes tu evaluación a las 16:00[\s\S]*¿Nos confirmas que vienes\?/);
  assert.equal(db.getCita(cita.id).recordatorios, '2d,1d,hoy');
});

test('si ya confirmó, no le vuelve a preguntar: solo el "te esperamos hoy"', async () => {
  const cita = nuevaCita({ inicio: DateTime.fromISO('2027-03-10T15:00', { zone: ZONA }), estado: 'asistencia_confirmada' });
  await recordatorios(DateTime.fromISO('2027-03-09T15:30', { zone: ZONA }));
  assert.equal(mensajesA(cita.telefono).length, 0, 'confirmada: no le manda el de 1 día');
  await recordatorios(DateTime.fromISO('2027-03-10T08:30', { zone: ZONA }));
  const m = mensajesA(cita.telefono);
  assert.equal(m.length, 1);
  assert.match(textoDe(m[0]), /Te esperamos hoy a las 15:00/);
  assert.equal(m[0].type, 'text', 'sin botones');
});

test('agendada con poca anticipación: salta a lo que corresponde y no recuerda recién agendada', () => {
  const ahora = DateTime.fromISO('2027-03-15T10:00', { zone: ZONA });
  const pronto = { inicio: DateTime.fromISO('2027-03-16T09:00', { zone: ZONA }).toISO(), recordatorios: '', creado: '2027-03-10 12:00:00' };
  assert.equal(recordatorioQueToca(pronto, ahora).paso.clave, '1d', 'a 23 h: manda el de 1 día y salta el de 2');
  assert.deepEqual(recordatorioQueToca(pronto, ahora).saltar, ['2d', '1d']);

  const recien = { ...pronto, creado: ahora.minus({ hours: 1 }).toUTC().toFormat('yyyy-MM-dd HH:mm:ss') };
  assert.equal(recordatorioQueToca(recien, ahora).paso, null, 'recién agendada: ya recibió su confirmación');

  const hoyTemprano = { inicio: DateTime.fromISO('2027-03-15T11:00', { zone: ZONA }).toISO(), recordatorios: '2d,1d', creado: '2027-03-10 12:00:00' };
  assert.equal(recordatorioQueToca(hoyTemprano, ahora), null, 'a menos de 2 h ya no se recuerda');
});

test('sin confirmar a 3 h: te avisa con el comando para liberarla; "libera" la cancela y le avisa al paciente', async () => {
  const cita = nuevaCita({ inicio: DateTime.fromISO('2027-03-20T15:00', { zone: ZONA }) });
  db.updateCita(cita.id, { recordatorios: '2d,1d,hoy' });

  await sinConfirmar(DateTime.fromISO('2027-03-20T11:00', { zone: ZONA }));
  assert.equal(avisos.filter((a) => a.includes(cita.telefono)).length, 0, 'a 4 h todavía no');
  await sinConfirmar(DateTime.fromISO('2027-03-20T12:10', { zone: ZONA }));
  const aviso = avisos.filter((a) => a.includes(cita.telefono));
  assert.equal(aviso.length, 1);
  assert.match(aviso[0], new RegExp(`no ha confirmado[\\s\\S]*libera ${cita.id}`));
  await sinConfirmar(DateTime.fromISO('2027-03-20T12:30', { zone: ZONA }));
  assert.equal(avisos.filter((a) => a.includes(cita.telefono)).length, 1, 'avisa una sola vez');

  await comandoAdmin('56987423993', `libera ${cita.id}`);
  assert.equal(db.getCita(cita.id).estado, 'liberada');
  assert.ok(canceladas.includes(cita.web_id), 'queda libre en la agenda Albar');
  assert.match(textoDe(mensajesA(cita.telefono).at(-1)), /la liberamos 🙏[\s\S]*te busco otra/);
  assert.match(textoDe(mensajesA('56987423993').at(-1)), /quedó libre/);
});

test('con accion "liberar", la suelta sola y le ofrece reagendar', async () => {
  negocio.sinConfirmar.accion = 'liberar';
  try {
    const cita = nuevaCita({ inicio: DateTime.fromISO('2027-03-22T16:00', { zone: ZONA }) });
    db.updateCita(cita.id, { recordatorios: '1d,hoy' });
    await sinConfirmar(DateTime.fromISO('2027-03-22T13:30', { zone: ZONA }));
    assert.equal(db.getCita(cita.id).estado, 'liberada');
    assert.ok(canceladas.includes(cita.web_id));
    assert.match(textoDe(mensajesA(cita.telefono).at(-1)), /la liberamos/);
    assert.match(avisos.at(-1), /Liberé la hora/);
  } finally {
    negocio.sinConfirmar.accion = 'avisar';
  }
});

test('no avisa de citas que nunca alcanzaron a recibir recordatorio', async () => {
  const cita = nuevaCita({ inicio: DateTime.fromISO('2027-03-25T15:00', { zone: ZONA }) });
  await sinConfirmar(DateTime.fromISO('2027-03-25T13:00', { zone: ZONA }));
  assert.equal(avisos.filter((a) => a.includes(cita.telefono)).length, 0);
});
