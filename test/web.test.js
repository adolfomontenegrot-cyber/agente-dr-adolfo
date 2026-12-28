// Modo web: el bot agenda en la web Albar. Se simulan la web (fetch) y Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.ADMIN_PHONES = '56992395121';
process.env.ALBAR_WEB_URL = 'https://web.test/';
process.env.BOT_API_SECRET = 'secreto-de-prueba-123456';

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const { procesarTurno, _usarClienteDePrueba } = await import('../src/agente.js');
const { pagosWeb, sincronizarAgendaWeb, confirmacionesExternas } = await import('../src/programador.js');
const web = await import('../src/web.js');

const TEL = '56911112222';
const manana = DateTime.now().setZone('America/Santiago').plus({ days: 1 }).toISODate();
const pasado = DateTime.now().setZone('America/Santiago').plus({ days: 2 }).toISODate();

// ---- Web simulada
const llamadas = [];
let estadoReserva = 'pendiente_pago';
const reservasExtra = [];
const reserva = () => ({
  id: 'web-1', estado: estadoReserva, tratamientoId: 'primera-consulta', tratamiento: 'Primera consulta',
  profesionalId: 'adolfo', profesional: 'Dr. Adolfo Montenegro', fecha: manana, inicio: '15:00', fin: '15:30',
  precio: 25000, abono: 25000, nombre: 'Camila Rojas Soto', telefono: '+56 9 1111 2222', correo: 'camila@gmail.com',
  origen: 'whatsapp', venceEn: DateTime.now().plus({ minutes: 60 }).toISO(), asistenciaConfirmada: false, tipo: 'paciente',
});
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  llamadas.push({ metodo: opts.method, ruta: u.pathname + u.search, auth: opts.headers?.Authorization, cuerpo: opts.body && JSON.parse(opts.body) });
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  if (u.pathname === '/api/bot/catalogo')
    return json({
      pagosOnline: true,
      tratamientos: [
        { id: 'primera-consulta', nombre: 'Primera consulta', categoria: 'evaluacion', descripcion: 'Revisión completa', precio: 25000, precioDesde: false, duracionMin: 60, cobroOnline: 25000, profesionales: ['adolfo'] },
        { id: 'sesion-tratamiento', nombre: 'Sesión de tratamiento', categoria: 'dental', descripcion: '', precio: 0, precioDesde: false, duracionMin: 60, cobroOnline: 0, profesionales: ['adolfo'] },
        { id: 'botox-3', nombre: 'Toxina botulínica 3 zonas', categoria: 'toxina', descripcion: '', precio: 180000, precioDesde: false, duracionMin: 30, cobroOnline: 20000, profesionales: ['maka'] },
      ],
      profesionales: [{ id: 'adolfo', nombre: 'Dr. Adolfo Montenegro' }, { id: 'maka', nombre: 'Dra. Makarena Berenguela' }],
    });
  if (u.pathname === '/api/bot/horas') return json({ dias: [{ fecha: manana, horas: ['10:00', '10:30', '11:00', '15:00', '15:30', '16:00', '16:30', '17:00'] }, { fecha: pasado, horas: ['09:00', '12:00'] }] });
  if (u.pathname === '/api/bot/reservas' && opts.method === 'POST') return json({ booking: reserva(), payUrl: 'https://pago.test/abc' }, 201);
  if (u.pathname === '/api/bot/reservas/web-1') return json({ booking: reserva() });
  if (u.pathname === '/api/bot/agenda')
    return json({
      reservas: [
        reserva(),
        { ...reserva(), id: 'web-2', estado: 'confirmada', origen: 'web', nombre: 'Pedro Pérez', telefono: '9 8888 7777', correo: 'p@x.cl' },
        { ...reserva(), id: 'web-3', estado: 'cancelada', telefono: '977776666' },
        ...reservasExtra,
      ],
    });
  return json({ error: 'no simulado' }, 404);
};

// ---- Claude simulado
let guion = [];
let ultimaPeticion;
_usarClienteDePrueba({ messages: { create: async (req) => { ultimaPeticion = req; const p = guion.shift(); assert.ok(p, 'Claude llamado de más'); return p(req); } } });
const usar = (name, input) => ({ type: 'tool_use', id: 't' + Math.random(), name, input });
const responde = (...content) => ({ content, stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn' });
const texto = (t) => ({ type: 'text', text: t });
const resultado = (req) => JSON.parse(req.messages.at(-1).content.filter((b) => b.type === 'tool_result').at(-1).content);
const llega = (t) => { db.addMensaje(TEL, 'user', t); db.updateContacto(TEL, { ultimo_entrante: new Date().toISOString(), nombre_whatsapp: 'Camila' }); };

test('elegir horas prefiere la tarde y deja máximo 3', () => {
  assert.deepEqual(web.elegirHoras(['10:00', '15:00', '15:30', '16:00', '16:30', '17:00']).length, 3);
  assert.ok(web.elegirHoras(['10:00', '15:00', '15:30', '16:00', '16:30', '17:00']).every((h) => h >= '14:00'));
  assert.deepEqual(web.elegirHoras(['10:00', '15:00']), ['10:00', '15:00']);
  assert.equal(web.telefonoWa('+56 9 1111 2222'), '56911112222');
  assert.equal(web.telefonoWa('911112222'), '56911112222');
});

test('flujo web: horas de la web → datos → reserva con link → pago confirmado solo', async () => {
  llega('hola, quiero agendar una evaluación');
  guion = [
    (req) => {
      assert.match(req.system[1].text, /id=primera-consulta · Primera consulta/, 'el catálogo de la web va en el prompt');
      assert.doesNotMatch(req.system[1].text, /Toxina/, 'solo van los tratamientos que usa el agente');
      assert.match(req.system[0].text, /Eres Mariana, la asistente virtual del Dr\. Adolfo Montenegro, Periodoncista \(c\)/);
      assert.match(req.system[2].text, /lead nuevo/);
      assert.ok(req.tools.some((t) => t.name === 'informar_comprobante'), 'usa las herramientas del modo web');
      return responde(usar('buscar_horas', { tratamiento_id: 'primera-consulta' }));
    },
    (req) => {
      const r = resultado(req);
      assert.equal(r.dias.length, 2);
      assert.equal(r.dias[0].horas.length, 2, 'máximo dos horas por día');
      assert.equal(r.dias[0].fecha, manana, 'primero el día en que ya tiene pacientes');
      return responde(texto(`¡Hola! ¿Cómo estás?\n${r.dias[0].etiqueta}: ${r.dias[0].horas.join(' o ')}`));
    },
  ];
  await procesarTurno({ telefono: TEL });
  assert.ok(llamadas.some((l) => l.ruta.startsWith('/api/bot/horas?t=primera-consulta') && l.auth === 'Bearer secreto-de-prueba-123456'));

  llega('a las 15:00');
  guion = [
    () => responde(usar('reservar_hora', { tratamiento_id: 'primera-consulta', fecha: manana, hora: '15:00' })),
    (req) => {
      const r = resultado(req);
      assert.match(r.resultado, /NO está reservada/);
      assert.match(r.siguiente_paso, /uno por uno.*nombre completo, correo/);
      return responde(texto('Perfecto, mándame tus datos 🙌'));
    },
  ];
  await procesarTurno({ telefono: TEL });
  assert.ok(db.getContacto(TEL).hora_elegida);
  assert.equal(db.citasActivasDe(TEL).length, 0);

  llega('Camila Rojas Soto, camila@gmail.com');
  guion = [
    () => responde(usar('guardar_datos_paciente', { nombre_completo: 'Camila Rojas Soto', correo: 'camila@gmail.com' })),
    (req) => {
      assert.match(resultado(req).siguiente_paso, /reservar_hora con tratamiento_id=primera-consulta/);
      return responde(usar('reservar_hora', { tratamiento_id: 'primera-consulta', fecha: manana, hora: '15:00' }));
    },
    (req) => {
      const r = resultado(req);
      assert.match(r.siguiente_paso, /https:\/\/pago\.test\/abc/);
      return responde(texto('Listo, paga aquí:\nhttps://pago.test/abc'));
    },
  ];
  await procesarTurno({ telefono: TEL });
  const post = llamadas.find((l) => l.ruta === '/api/bot/reservas');
  assert.equal(post.cuerpo.rut, null, 'el RUT se pide después del pago');
  assert.equal(post.cuerpo.email, 'camila@gmail.com');
  assert.equal(post.cuerpo.phone, '+56 9 1111 2222');
  let [cita] = db.citasActivasDe(TEL);
  assert.equal(cita.estado, 'pendiente_pago');
  assert.equal(cita.web_id, 'web-1');
  assert.equal(db.getContacto(TEL).hora_elegida, null);

  // Paga en la web → el programador lo detecta y manda el resumen
  estadoReserva = 'confirmada';
  await pagosWeb();
  cita = db.getCita(cita.id);
  assert.equal(cita.estado, 'confirmada');
  assert.equal(cita.confirmacion_enviada, 1);
  assert.match(db.getHistorial(TEL, 50).map((m) => m.texto).join('\n'), /Tu hora quedó confirmada ✅[\s\S]*¿cuál es tu RUT\?[\s\S]*\[Ubicación enviada: 7 Norte 645, oficina 906/);
  assert.equal(guion.length, 0);
});

test('sincroniza reservas hechas en la web para recordarlas por WhatsApp', async () => {
  await sincronizarAgendaWeb();
  const pedro = db.getCitaPorWebId('web-2');
  assert.ok(pedro, 'crea la cita local de una reserva web confirmada');
  assert.equal(pedro.telefono, '56988887777');
  assert.equal(pedro.confirmacion_enviada, 1, 'no le reenvía confirmación');
  assert.equal(db.getContacto('56988887777').nombre_completo, 'Pedro Pérez');
  assert.equal(db.getCitaPorWebId('web-3'), undefined, 'las canceladas no se traen');
});

test('si una reserva se borra en Albar, la cita local se cancela', async () => {
  reservasExtra.push({ ...reserva(), id: 'web-borrar', estado: 'confirmada', origen: 'panel', nombre: 'Borrada Test', telefono: '+56 9 5555 6666' });
  await sincronizarAgendaWeb();
  assert.equal(db.getCitaPorWebId('web-borrar').estado, 'confirmada');
  reservasExtra.splice(reservasExtra.findIndex((r) => r.id === 'web-borrar'), 1);
  await sincronizarAgendaWeb();
  assert.equal(db.getCitaPorWebId('web-borrar').estado, 'cancelada');
});

test('si el Dr. agenda por fuera de Mariana, al paciente le llega la confirmación', async () => {
  // La primera sincronización (test anterior) no le escribió a nadie; una reserva nueva sí queda pendiente
  reservasExtra.push({ ...reserva(), id: 'web-4', estado: 'confirmada', origen: 'panel', nombre: 'Yasna Díaz', telefono: '+56 9 3333 4444', tratamiento: 'Sesión de tratamiento' });
  await sincronizarAgendaWeb();
  const yasna = db.getCitaPorWebId('web-4');
  assert.equal(yasna.confirmacion_enviada, 2);
  assert.equal(db.getCitaPorWebId('web-2').confirmacion_enviada, 1);

  const deNoche = DateTime.now().setZone('America/Santiago').set({ hour: 23, minute: 0 });
  await confirmacionesExternas(deNoche);
  assert.equal(db.getCita(yasna.id).confirmacion_enviada, 2, 'de noche espera');

  const enLaManana = DateTime.now().setZone('America/Santiago').set({ hour: 10, minute: 0 });
  await confirmacionesExternas(enLaManana);
  assert.equal(db.getCita(yasna.id).confirmacion_enviada, 1);
  assert.match(db.getHistorial('56933334444', 10).map((m) => m.texto).join('\n'), /Soy Mariana[\s\S]*Tu sesión de tratamiento quedó agendada para el/);
});
