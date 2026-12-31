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

test('seguimiento a lead que dejó de responder: a la hora, a las 3 h y a las 23 h', async () => {
  const tel = '56955556666';
  const mediodia = DateTime.now().setZone('America/Santiago').set({ hour: 12, minute: 0, second: 0, millisecond: 0 });
  const iso = (d) => d.toUTC().toISO();
  db.addMensaje(tel, 'user', 'cuánto sale la limpieza');
  db.addMensaje(tel, 'assistant', '$35.000. ¿Te busco hora?');
  const entrante = mediodia.minus({ minutes: 30 });
  db.updateContacto(tel, { estado: 'conversando', motivo: 'limpieza', ultimo_entrante: iso(entrante), ultimo_saliente: iso(entrante.plus({ minutes: 1 })) });
  await seguimientos(mediodia);
  assert.equal(db.getContacto(tel).seguimientos_enviados, 0, 'a los 30 min todavía no');

  await seguimientos(entrante.plus({ minutes: 61 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 1, 'a la hora');
  db.updateContacto(tel, { ultimo_saliente: iso(entrante.plus({ minutes: 61 })) });
  await seguimientos(entrante.plus({ minutes: 62 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 1, 'no repite antes de tiempo');

  await seguimientos(entrante.plus({ hours: 3, minutes: 5 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 2, 'a las 3 h');
  db.updateContacto(tel, { ultimo_saliente: iso(entrante.plus({ hours: 3, minutes: 5 })) });

  await seguimientos(entrante.plus({ hours: 23, minutes: 5 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 3, 'a las 23 h, el último');
  assert.equal(db.getContacto(tel).estado, 'perdido');
});

test('seguimiento: si la ventana se cierra de noche, el último se adelanta y no salen dos seguidos', async () => {
  const tel = '56955557777';
  const dia = DateTime.now().setZone('America/Santiago').set({ hour: 8, minute: 0, second: 0, millisecond: 0 });
  const iso = (d) => d.toUTC().toISO();
  // Escribió a las 7:00 → la ventana se cierra a las 6:30 de mañana, cuando no se escribe
  const entrante = dia.minus({ hours: 1 });
  db.addMensaje(tel, 'user', 'me sangran las encías');
  db.updateContacto(tel, { estado: 'conversando', motivo: 'sangrado', seguimientos_enviados: 2, ultimo_entrante: iso(entrante), ultimo_saliente: iso(entrante.plus({ hours: 3 })) });
  await seguimientos(dia.set({ hour: 18 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 2, 'a las 18:00 todavía no');
  await seguimientos(dia.set({ hour: 20, minute: 10 }));
  assert.equal(db.getContacto(tel).seguimientos_enviados, 3, 'sale a las 20:10, antes de que cierre la ventana');

  // Escribió de noche: el de la hora y el de las 3 h no salen juntos a las 9:00
  const tel2 = '56955558888';
  const noche = dia.minus({ days: 1 }).set({ hour: 23 });
  db.addMensaje(tel2, 'user', 'hola');
  db.updateContacto(tel2, { estado: 'conversando', motivo: 'control', ultimo_entrante: iso(noche), ultimo_saliente: iso(noche.plus({ minutes: 1 })) });
  const nueve = dia.set({ hour: 9, minute: 0 });
  await seguimientos(nueve);
  assert.equal(db.getContacto(tel2).seguimientos_enviados, 1);
  db.updateContacto(tel2, { ultimo_saliente: iso(nueve) });
  await seguimientos(nueve.plus({ minutes: 1 }));
  assert.equal(db.getContacto(tel2).seguimientos_enviados, 1, 'el segundo espera');
  await seguimientos(nueve.plus({ hours: 2, minutes: 1 }));
  assert.equal(db.getContacto(tel2).seguimientos_enviados, 2);
});
