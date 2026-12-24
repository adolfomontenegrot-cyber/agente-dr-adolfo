// Simula una conversación completa sin llamar a Meta, Google ni Claude (Claude se reemplaza por un guion).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.ADMIN_PHONES = '56987423993';

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const { procesarTurno, _usarClienteDePrueba } = await import('../src/agente.js');
const { pagosPendientes, seguimientos } = await import('../src/programador.js');

const TEL = '56911112222';
let guion = [];
let ultimaPeticion;
const peticiones = [];
_usarClienteDePrueba({
  messages: {
    create: async (req) => {
      ultimaPeticion = req;
      peticiones.push(structuredClone(req));
      const paso = guion.shift();
      assert.ok(paso, 'Claude fue llamado más veces de lo esperado');
      return paso(req);
    },
  },
});

const usar = (name, input, id = 't' + Math.random()) => ({ type: 'tool_use', id, name, input });
const responde = (...content) => ({ content, stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn' });
const texto = (t) => ({ type: 'text', text: t });
const resultadoDe = (req, nombre) => {
  const ult = req.messages[req.messages.length - 1];
  const r = ult.content.filter((b) => b.type === 'tool_result').at(-1);
  return JSON.parse(r.content);
};
const historial = () => db.getHistorial(TEL, 100).map((m) => `${m.rol}: ${m.texto}`);

function llegaMensaje(t) {
  db.addMensaje(TEL, 'user', t);
  db.updateContacto(TEL, { ultimo_entrante: new Date().toISOString(), nombre_whatsapp: 'Camila' });
}

test('flujo completo: lead → horas → reserva → datos → comprobante → confirmación', async () => {
  let horaElegida;

  // 1) Llega el lead
  llegaMensaje('hola, me sangran las encías al cepillarme');
  guion = [
    () => responde(
      usar('actualizar_lead', { motivo: 'sangrado de encías', sintomas: 'gingivorragia al cepillado', calificacion: 'tibio' }),
      usar('buscar_horas', { tipo: 'evaluacion' })
    ),
    (req) => {
      const r = resultadoDe(req);
      assert.ok(r.dias?.length, 'buscar_horas devolvió días');
      horaElegida = r.dias[0].horas[0].inicio;
      return responde(texto(`¡Hola Camila! ¿Cómo estás? 😊\nEso se llama gingivitis.\n---\n${r.dias[0].etiqueta}: ${r.dias[0].horas[0].hora}\n¿Te acomoda?`));
    },
  ];
  const t1 = await procesarTurno({ telefono: TEL });
  assert.equal(t1.partes.length, 2, 'el "---" separa en dos mensajes');
  const ficha = ultimaPeticion.messages.at(-1).content.at(-1);
  assert.equal(ficha.type, 'text', 'la ficha actualizada va junto a los resultados');
  assert.match(ficha.text, /Motivo: sangrado de encías/);
  assert.equal(JSON.stringify(peticiones[0].system), JSON.stringify(ultimaPeticion.system), 'el system no cambia dentro del turno');

  // 2) Elige la hora
  llegaMensaje('sí, esa me sirve');
  guion = [
    () => responde(usar('reservar_hora', { tipo: 'evaluacion', inicio: horaElegida })),
    (req) => {
      const r = resultadoDe(req);
      assert.ok(r.cita_id, 'se creó la cita');
      assert.match(r.siguiente_paso, /nombre completo, RUT, fecha de nacimiento, correo/);
      return responde(texto('Perfecto. Mándame tu nombre completo, RUT, fecha de nacimiento y correo 🙌'));
    },
  ];
  await procesarTurno({ telefono: TEL });
  let [cita] = db.citasActivasDe(TEL);
  assert.equal(cita.estado, 'pendiente_pago');
  assert.ok(cita.event_id);

  // 3) Manda los datos (primero con RUT malo)
  llegaMensaje('Camila Rojas Soto, 12345678-9, 15/03/1990, camila@gmail.com');
  guion = [
    () => responde(usar('guardar_datos_paciente', { nombre_completo: 'Camila Rojas Soto', rut: '12345678-9', fecha_nacimiento: '15/03/1990', correo: 'camila@gmail.com' })),
    (req) => {
      const r = resultadoDe(req);
      assert.deepEqual(r.faltan, ['RUT']);
      assert.match(r.problemas[0], /RUT/);
      return responde(usar('guardar_datos_paciente', { rut: '12.345.678-5' }));
    },
    (req) => {
      const r = resultadoDe(req);
      assert.deepEqual(r.faltan, []);
      assert.match(r.siguiente_paso, /mpago\.la/);
      return responde(texto('¡Gracias! Para dejarla confirmada, el abono es de $10.000:\nhttps://mpago.la/1vNMjNM\nMe mandas la foto del comprobante 🙏'));
    },
  ];
  await procesarTurno({ telefono: TEL });
  assert.equal(db.getContacto(TEL).rut, '12.345.678-5');

  // 4a) Dice que pagó pero sin foto → no se confirma
  llegaMensaje('ya pagué');
  guion = [
    () => responde(usar('registrar_comprobante', { cita_id: cita.id, monto_visto: 10000, detalle: 'dice que pagó' })),
    (req) => {
      assert.match(resultadoDe(req).error, /foto/);
      return responde(texto('¡Genial! ¿Me mandas la foto del comprobante?'));
    },
  ];
  await procesarTurno({ telefono: TEL });
  assert.equal(db.citasActivasDe(TEL)[0].estado, 'pendiente_pago');

  // 4b) Manda la foto
  llegaMensaje('[Envió una imagen]');
  guion = [
    (req) => {
      const ult = req.messages[req.messages.length - 1];
      assert.equal(ult.content[0].type, 'image', 'Claude ve la imagen');
      return responde(usar('registrar_comprobante', { cita_id: cita.id, monto_visto: 10000, detalle: 'Mercado Pago, hoy, op 123' }));
    },
    (req) => {
      assert.match(resultadoDe(req).resultado, /confirmada/);
      return responde(texto('¡Nos vemos! 😊'));
    },
  ];
  await procesarTurno({ telefono: TEL, adjuntos: [{ base64: 'aGVsbG8=', mime: 'image/jpeg' }] });
  cita = db.citasActivasDe(TEL)[0];
  assert.equal(cita.estado, 'confirmada');
  assert.equal(cita.confirmacion_enviada, 1);
  const h = historial().join('\n');
  assert.match(h, /Tu hora quedó confirmada ✅/);
  assert.match(h, /7 Norte 645/);
  assert.equal(guion.length, 0);
});

test('hora sin pago se libera sola', async () => {
  const tel = '56933334444';
  const inicio = DateTime.now().plus({ days: 3 }).set({ hour: 16, minute: 0, second: 0, millisecond: 0 });
  const cita = db.crearCita({ telefono: tel, tipo: 'evaluacion', inicio: inicio.toISO(), fin: inicio.plus({ minutes: 45 }).toISO(), estado: 'pendiente_pago', event_id: 'x', abono: 10000 });
  db.updateContacto(tel, { ultimo_entrante: new Date().toISOString() });
  await pagosPendientes(DateTime.now().plus({ hours: 13 }));
  assert.equal(db.getCita(cita.id).estado, 'liberada');
});

test('seguimiento a lead que dejó de responder: a las 24 h y a los 3 días', async () => {
  const tel = '56955556666';
  const mediodia = DateTime.now().setZone('America/Santiago').set({ hour: 12, minute: 0 });
  const hace4h = mediodia.minus({ hours: 4 });
  const hace25h = mediodia.minus({ hours: 25 });
  db.addMensaje(tel, 'user', 'cuánto sale la limpieza');
  db.addMensaje(tel, 'assistant', '$35.000. ¿Te busco hora?');
  db.updateContacto(tel, { estado: 'conversando', ultimo_entrante: hace4h.toUTC().toISO(), ultimo_saliente: hace4h.plus({ minutes: 1 }).toUTC().toISO() });
  await seguimientos(mediodia);
  assert.equal(db.getContacto(tel).seguimientos_enviados, 0, 'a las 4 h todavía no');
  db.updateContacto(tel, { ultimo_entrante: hace25h.toUTC().toISO(), ultimo_saliente: hace25h.plus({ minutes: 1 }).toUTC().toISO() });
  await seguimientos(mediodia);
  assert.equal(db.getContacto(tel).seguimientos_enviados, 1);
  await seguimientos(mediodia);
  assert.equal(db.getContacto(tel).seguimientos_enviados, 1, 'no repite antes de tiempo');
});
