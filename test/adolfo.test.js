// Agente del Dr. Adolfo: lista de pacientes, órdenes por WhatsApp, respuestas de pacientes y página privada.
// Se simulan la web Albar (fetch) y Claude. Los datos de pacientes son inventados.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.ADMIN_PHONES = '56992395121';
process.env.ALBAR_WEB_URL = 'https://web.test';
process.env.BOT_API_SECRET = 'secreto-de-prueba-123456';
process.env.ALBAR_PROFESIONAL_ID = 'adolfo';
process.env.CORREO_RESPALDO = 'respaldo@consulta.cl';

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const { sincronizarPacientes, estadoDe } = await import('../src/pacientes.js');
const { bloqueParaVarios, ordenarParaPaciente } = await import('../src/bloques.js');
const { procesarTurno, _usarClienteDePrueba } = await import('../src/agente.js');
const { procesarAdmin, _usarClienteDePruebaAdmin } = await import('../src/admin-agente.js');
const { crearApp } = await import('../src/index.js');

const ADMIN = '56992395121';
const YASNA = '56911110001';
const JAIME = '56911110002';
const ROSA = '56911110003';
const Z = 'America/Santiago';
const d1 = DateTime.now().setZone(Z).plus({ days: 1 }).toISODate();
const d2 = DateTime.now().setZone(Z).plus({ days: 2 }).toISODate();

// ------------------------------------------------------------ Web simulada
const llamadas = [];
const reservas = new Map(); // id → booking
let siguiente = 1;
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host !== 'web.test') return fetchReal(url, opts);
  const cuerpo = opts.body ? JSON.parse(opts.body) : null;
  llamadas.push({ metodo: opts.method || 'GET', ruta: u.pathname + u.search, cuerpo });
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  const p = u.pathname;
  if (p === '/api/bot/catalogo')
    return json({
      pagosOnline: true,
      tratamientos: [
        { id: 'primera-consulta', nombre: 'Primera consulta', categoria: 'evaluacion', descripcion: '', precio: 25000, precioDesde: false, duracionMin: 60, cobroOnline: 25000, profesionales: ['adolfo'] },
        { id: 'sesion-tratamiento', nombre: 'Sesión de tratamiento', categoria: 'dental', descripcion: '', precio: 0, precioDesde: false, duracionMin: 60, cobroOnline: 0, profesionales: ['adolfo'] },
      ],
      profesionales: [{ id: 'adolfo', nombre: 'Dr. Adolfo Montenegro' }],
    });
  if (p === '/api/bot/horas') {
    const todas = [
      { fecha: d1, horas: ['09:00', '10:00', '11:00', '16:00', '17:00'] },
      { fecha: d2, horas: ['10:00', '11:00', '12:00', '15:00'] },
    ];
    const desde = u.searchParams.get('desde');
    const dias = Number(u.searchParams.get('dias')) || 3;
    // Quita las horas ya reservadas
    const ocupadas = [...reservas.values()].filter((b) => b.estado !== 'cancelada');
    const libres = todas
      .filter((d) => !desde || d.fecha >= desde)
      .map((d) => ({ fecha: d.fecha, horas: d.horas.filter((h) => !ocupadas.some((b) => b.fecha === d.fecha && b.inicio === h)) }))
      .filter((d) => d.horas.length)
      .slice(0, dias);
    return json({ dias: libres });
  }
  if (p === '/api/bot/pacientes') return json({ pacientes: pacientesWeb });
  if (p === '/api/bot/agenda') {
    // El día 2 ya tiene una paciente de 13:00 a 14:00 (de otra parte de la agenda)
    const ya = { id: 'otra', estado: 'confirmada', fecha: d2, inicio: '13:00', fin: '14:00', profesionalId: 'adolfo', telefono: '+56 9 5555 4444', nombre: 'Otra', tratamiento: 'Higiene' };
    return json({ reservas: [ya, ...reservas.values()] });
  }
  if (p === '/api/bot/reservas' && opts.method === 'POST') {
    const id = `w${siguiente++}`;
    const [hh, mm] = cuerpo.start.split(':').map(Number);
    const fin = `${String(hh + 1).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    const gratis = cuerpo.treatmentId === 'sesion-tratamiento';
    const b = {
      id, estado: gratis ? 'confirmada' : 'pendiente_pago', tratamientoId: cuerpo.treatmentId,
      tratamiento: gratis ? 'Sesión de tratamiento' : 'Primera consulta', profesionalId: 'adolfo', profesional: 'Dr. Adolfo Montenegro',
      fecha: cuerpo.date, inicio: cuerpo.start, fin, precio: gratis ? 0 : 25000, abono: gratis ? 0 : 25000,
      nombre: cuerpo.name, telefono: cuerpo.phone, correo: cuerpo.email, origen: 'whatsapp',
      venceEn: gratis ? '' : DateTime.now().plus({ minutes: 60 }).toISO(), asistenciaConfirmada: false, tipo: 'paciente',
    };
    reservas.set(id, b);
    return json({ booking: b, payUrl: gratis ? '' : 'https://pago.test/x' }, 201);
  }
  const m = p.match(/^\/api\/bot\/reservas\/([^/]+)(?:\/(\w+))?$/);
  if (m) {
    const b = reservas.get(m[1]);
    if (!b) return json({ error: 'No existe' }, 404);
    if (m[2] === 'asistencia') b.asistenciaConfirmada = true;
    if (m[2] === 'cancelar') b.estado = 'cancelada';
    if (m[2] === 'reagendar') Object.assign(b, { fecha: cuerpo.date, inicio: cuerpo.start, fin: `${String(Number(cuerpo.start.slice(0, 2)) + 1).padStart(2, '0')}:${cuerpo.start.slice(3)}` });
    return json({ booking: b });
  }
  return json({ error: 'no simulado' }, 404);
};

// ------------------------------------------------------------ Claude simulado
let guion = [];
const falso = { messages: { create: async (req) => { const p = guion.shift(); assert.ok(p, 'Claude llamado de más'); return p(req); } } };
_usarClienteDePrueba(falso);
_usarClienteDePruebaAdmin(falso);
const usar = (name, input) => ({ type: 'tool_use', id: 't' + Math.random(), name, input });
const responde = (...content) => ({ content, stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn' });
const texto = (t) => ({ type: 'text', text: t });
const resultado = (req) => JSON.parse(req.messages.at(-1).content.filter((b) => b.type === 'tool_result').at(-1).content);
const llega = (tel, t) => {
  db.addMensaje(tel, 'user', t);
  db.updateContacto(tel, { ultimo_entrante: new Date().toISOString() });
};
const historial = (tel) => db.getHistorial(tel, 100).map((m) => m.texto).join('\n');

// Avisos al Dr. Adolfo (salen por consola en modo prueba)
const avisos = [];
const logOriginal = console.log;
console.log = (...a) => {
  if (a[0] === '[AVISO ADMIN]') avisos.push(String(a[1]));
  else if (process.env.VERBOSE) logOriginal(...a);
};

// Lista de pacientes tal como la entrega la web Albar (/api/bot/pacientes)
const pacientesWeb = [
  { id: 'p1', nombre: 'Yasna', apellidos: 'Alvear', rut: '11.111.111-1', telefono: `+${YASNA}`, correo: 'yasna@correo.cl', nacimiento: '1990-01-02', estado: 'en_tratamiento', tratamientos: 'Tratamiento Periodontal', presupuesto: 120240, pagado: 60240, planGenerado: '2026-09-22' },
  { id: 'p2', nombre: 'Jaime', apellidos: 'Ramírez', rut: '', telefono: JAIME, correo: '', nacimiento: '', estado: 'en_tratamiento', tratamientos: 'Tratamiento periodontal', presupuesto: 0, pagado: 0, planGenerado: '' },
  { id: 'p3', nombre: 'Rosa', apellidos: 'Pérez Soto', rut: '', telefono: '9 1111 0003', correo: 'rosa@correo.cl', nacimiento: '', estado: 'presupuesto_pendiente', tratamientos: 'Tratamiento Periodontal', presupuesto: 97200, pagado: 0, planGenerado: '' },
  { id: 'p4', nombre: 'Sin', apellidos: 'Celular', rut: '', telefono: '', correo: '', nacimiento: '', estado: 'evaluado', tratamientos: '', presupuesto: 0, pagado: 0, planGenerado: '' },
  { id: 'p5', nombre: 'Jaime', apellidos: 'Repetido', rut: '', telefono: `+${JAIME}`, correo: '', nacimiento: '', estado: '', tratamientos: '', presupuesto: 0, pagado: 0, planGenerado: '' },
];

test('la lista de pacientes se trae de la web Albar', async () => {
  assert.equal(estadoDe('En tratamiento (pagó)'), 'en_tratamiento');
  assert.equal(estadoDe('Presupuesto entregado, no aceptó'), 'presupuesto_pendiente');
  assert.equal(estadoDe('Evaluado, sin presupuesto'), 'evaluado');
  assert.equal(estadoDe('presupuesto_pendiente'), 'presupuesto_pendiente');
  assert.equal(estadoDe('No llegó a su evaluación'), 'no_asistio');
  assert.equal(await sincronizarPacientes(), 3, 'sin celular y celular repetido no entran');
  assert.equal(db.getPaciente(YASNA).rut, '11.111.111-1');
  assert.equal(db.getPaciente(JAIME).correo, null);
  assert.equal(db.getPaciente(ROSA).nombre, 'Rosa', 'celular sin +56 se normaliza');
  assert.equal(db.getPaciente(ROSA).estado, 'presupuesto_pendiente');
  assert.equal(await sincronizarPacientes({ siPasaron: 60_000 }), null, 'no la vuelve a pedir tan seguido');
  assert.equal(db.buscarPacientesPorNombre('jaime ramirez')[0].telefono, JAIME, 'busca sin tildes');
});

test('horas en bloque: seguidas, el mismo día y pegadas a lo agendado', () => {
  const dias = [
    { fecha: '2027-01-04', horas: ['09:00', '10:00', '11:00', '16:00'] },
    { fecha: '2027-01-05', horas: ['10:00', '11:00', '12:00', '15:00'] },
  ];
  const ya = [{ fecha: '2027-01-05', inicio: '13:00', fin: '14:00', estado: 'confirmada' }];
  // Dos pacientes: el día 5 queda pegado a la paciente de las 13:00 (11:00 y 12:00)
  assert.deepEqual(bloqueParaVarios(dias, ya, 60, 2), [
    { fecha: '2027-01-05', hora: '11:00' },
    { fecha: '2027-01-05', hora: '12:00' },
  ]);
  // Cuatro pacientes: tres seguidos pegados a la de las 13:00 y el cuarto el mismo día, para ir una sola vez
  const cuatro = bloqueParaVarios(dias, ya, 60, 4);
  assert.deepEqual(cuatro.map((x) => `${x.fecha.slice(-2)} ${x.hora}`), ['05 10:00', '05 11:00', '05 12:00', '05 15:00']);
  // Cinco: ese día ya no caben y se usa un segundo día
  assert.equal(new Set(bloqueParaVarios(dias, ya, 60, 5).map((x) => x.fecha)).size, 2);
  // Para un paciente: primero el día con hora pegada
  const orden = ordenarParaPaciente(dias, ya, 60);
  assert.equal(orden[0].fecha, '2027-01-05');
  assert.equal(orden[0].horas[0].hora, '12:00');
  assert.equal(orden[0].horas[0].pegada, true);
});

let lote;
test('orden por WhatsApp: busca, propone, no envía sin un sí nuevo y después envía', async () => {
  db.updateContacto(ADMIN, { ultimo_entrante: new Date().toISOString() });
  guion = [
    (req) => {
      assert.match(req.system[0].text, /Estás hablando con el Dr\. Adolfo/);
      return responde(usar('buscar_paciente', { texto: 'Yasna' }), usar('buscar_paciente', { texto: 'Jaime' }));
    },
    (req) => {
      const rs = req.messages.at(-1).content.filter((b) => b.type === 'tool_result').map((b) => JSON.parse(b.content));
      assert.equal(rs[0].pacientes[0].telefono, YASNA);
      assert.equal(rs[1].pacientes[0].telefono, JAIME);
      return responde(usar('proponer_agenda', { pacientes: [{ telefono: YASNA }, { telefono: JAIME }] }));
    },
    (req) => {
      const r = resultado(req);
      lote = r.lote;
      assert.match(r.propuesta, /Yasna 11:00, Jaime 12:00 \(ese día ya tienes 1 paciente\)/, 'bloque pegado a la paciente de las 13:00');
      // Aunque Claude intente enviar en el mismo turno, el sistema no lo deja
      return responde(usar('enviar_propuesta', { lote }));
    },
    (req) => {
      assert.match(resultado(req).error, /se creó recién/);
      return responde(texto('Propuesta:\n...\n¿Envío?'));
    },
  ];
  await procesarAdmin(ADMIN, 'agenda a Yasna y a Jaime');
  assert.equal(db.ordenesDeLote(lote).every((o) => o.estado === 'propuesta'), true);
  assert.equal(llamadas.filter((l) => l.ruta === '/api/bot/reservas').length, 0, 'todavía no reserva nada');

  guion = [
    () => responde(usar('enviar_propuesta', { lote })),
    (req) => {
      assert.equal(resultado(req).enviados, 2);
      return responde(texto('Listo, enviado a los dos.'));
    },
  ];
  await procesarAdmin(ADMIN, 'sí');
  const os = db.ordenesDeLote(lote);
  assert.deepEqual(os.map((o) => o.estado), ['enviada', 'enviada']);
  const posts = llamadas.filter((l) => l.ruta === '/api/bot/reservas');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].cuerpo.treatmentId, 'sesion-tratamiento');
  assert.equal(posts.find((p) => p.cuerpo.phone === `+${JAIME}`).cuerpo.email, 'respaldo@consulta.cl', 'sin correo usa el de respaldo');
  assert.match(historial(YASNA), /Hola Yasna, ¿cómo estás\? Soy Mariana, la asistente virtual del Dr\. Adolfo Montenegro\.\nTengo la misión de agendarte: te reservamos el .+ a las 11:00/);
});

test('"Envía" con una propuesta pendiente la manda directo, sin volver a armarla', async () => {
  const { comandoAdmin, esSiEnvia } = await import('../src/admin.js');
  const { proponerInvitacion } = await import('../src/ordenes.js');
  for (const t of ['si', 'Sí', 'Envía', 'envialo', 'dale', 'Sí, envía', 'ok']) assert.ok(esSiEnvia(t), t);
  for (const t of ['si pero a las 12', 'agenda a Cruz', 'sin enviar']) assert.ok(!esSiEnvia(t), t);
  const OTRO = '56977770001';
  db.updateContacto(OTRO, { nombre_completo: 'Paciente Prueba Envía' });
  const p = proponerInvitacion('control', [OTRO]);
  guion = []; // no debe llamar a Claude
  await comandoAdmin(ADMIN, 'Envía');
  assert.deepEqual(db.ordenesDeLote(p.lote).map((o) => o.estado), ['enviada']);
  assert.match(db.getHistorial(`admin:${ADMIN}`, 5).at(-1).texto, /Listo, envié 1/);
});

test('el paciente confirma: se marca en la web, le llega la confirmación y se avisa al Dr.', async () => {
  llega(YASNA, 'Sí, puedo ir');
  guion = [
    (req) => {
      const ctx = req.system.at(-1).text;
      assert.match(ctx, /Paciente conocido del Dr\. Adolfo: Yasna Alvear · estado: En tratamiento/);
      const id = Number(ctx.match(/Orden abierta #(\d+) \(agenda\)/)[1]);
      return responde(usar('responder_orden', { orden_id: id, respuesta: 'si' }));
    },
    (req) => {
      assert.match(resultado(req).resultado, /ya se envió/);
      return responde(texto(''));
    },
  ];
  await procesarTurno({ telefono: YASNA });
  assert.match(historial(YASNA), /Listo Yasna, tu hora quedó confirmada:\n.+ a las 11:00\n7 Norte 645, of\. 906, Viña del Mar\./);
  const o = db.ordenesDeLote(lote).find((x) => x.telefono === YASNA);
  assert.equal(o.estado, 'confirmada');
  assert.equal([...reservas.values()].find((b) => b.telefono === `+${YASNA}`).asistenciaConfirmada, true, 'quedó confirmada en la web');
  assert.ok(avisos.some((a) => /Yasna Alvear confirmó/.test(a)));
  assert.equal(db.getContacto(YASNA).nombre_completo, 'Yasna Alvear', 'los datos del paciente se completan solos');
});

test('el paciente pide otro horario: se busca, se mueve la hora y queda confirmada', async () => {
  llega(JAIME, 'Ese día no puedo, ¿hay otro?');
  const ctxOrden = () => Number(db.ordenesAbiertasDe(JAIME)[0].id);
  const citaId = db.ordenesAbiertasDe(JAIME)[0].cita_id;
  guion = [
    () => responde(usar('responder_orden', { orden_id: ctxOrden(), respuesta: 'otro_horario' })),
    (req) => {
      assert.match(resultado(req).resultado, new RegExp(`reagendar_hora con cita_id=${citaId}`));
      return responde(usar('buscar_horas', { tratamiento_id: 'sesion-tratamiento', desde_fecha: d1 }));
    },
    (req) => {
      const r = resultado(req);
      assert.ok(r.dias.length >= 1);
      return responde(texto(`¿Te sirve el ${r.dias[0].etiqueta} a las ${r.dias[0].horas[0]}?`));
    },
  ];
  await procesarTurno({ telefono: JAIME });
  assert.equal(db.ordenesAbiertasDe(JAIME)[0].estado, 'otro_horario');

  llega(JAIME, 'el primer día a las 16:00 me sirve');
  guion = [
    () => responde(usar('reagendar_hora', { cita_id: citaId, fecha: d1, hora: '16:00' })),
    (req) => {
      assert.match(resultado(req).resultado, /confirmada.*no lo repitas/);
      return responde(texto(''));
    },
  ];
  await procesarTurno({ telefono: JAIME });
  const o = db.ordenesDeLote(lote).find((x) => x.telefono === JAIME);
  assert.equal(o.estado, 'confirmada');
  assert.equal(o.hora, '16:00');
  assert.match(historial(JAIME), /tu hora quedó confirmada:\n.+ a las 16:00/);
});

test('panel de Albar: pide la clave, invita con propuesta previa y la paciente agenda sola', async () => {
  const servidor = crearApp().listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const auth = { Authorization: 'Bearer secreto-de-prueba-123456', 'Content-Type': 'application/json' };
  const post = (ruta, cuerpo) => fetch(base + ruta, { method: 'POST', headers: auth, body: JSON.stringify(cuerpo) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  try {
    assert.equal((await fetch(`${base}/ordenes`)).status, 401, 'sin clave no responde');
    const { ordenes } = await (await fetch(`${base}/ordenes`, { headers: auth })).json();
    assert.ok(ordenes.some((o) => o.paciente === 'Yasna Alvear' && o.estadoTexto === 'Confirmó'));
    assert.ok(ordenes.some((o) => o.paciente === 'Jaime Ramírez' && /16:00/.test(o.cuando)));

    assert.equal((await post('/ordenes/proponer', { tipo: 'recaptura', telefonos: ['+56 9 9999 0000'] })).status, 400, 'solo pacientes de la lista');
    const prop = await post('/ordenes/proponer', { tipo: 'recaptura', telefonos: ['+56 9 1111 0003'] });
    assert.deepEqual(prop.nombres, ['Rosa Pérez Soto']);
    assert.equal(db.ordenesAbiertasDe(ROSA).length, 0, 'proponer no envía nada');
    const env = await post('/ordenes/enviar', { lote: prop.lote });
    assert.equal(env.enviados, 1);
    assert.match(historial(ROSA), /pudiste pensar en tu tratamiento de encías\. Lo complejo de la periodontitis es que avanza sin doler[\s\S]*¿Te animas a empezar o lo dejamos para más adelante\?/);

    const prim = await post('/ordenes/proponer', { tipo: 'primera', telefonos: [JAIME] });
    assert.equal((await post('/ordenes/enviar', { lote: prim.lote })).enviados, 1);
    assert.match(historial(JAIME), /Quedó pendiente tu primera consulta para revisar tus encías\./);

    const agenda = await post('/ordenes/proponer', { tipo: 'agenda', telefonos: [YASNA] });
    assert.match(agenda.propuesta, /Yasna \d{2}:\d{2}/);
  } finally {
    servidor.close();
  }

  // Rosa responde que sí y agenda: la invitación se cierra sola
  llega(ROSA, 'sí, me gustaría empezar');
  guion = [
    (req) => {
      assert.match(req.system.at(-1).text, /Orden abierta #\d+ \(recaptura\)/);
      return responde(usar('reservar_hora', { tratamiento_id: 'sesion-tratamiento', fecha: d2, hora: '15:00' }));
    },
    (req) => {
      assert.match(resultado(req).resultado, /confirmada/);
      return responde(texto(''));
    },
  ];
  await procesarTurno({ telefono: ROSA });
  const [o] = db.ordenesRecientes(1).filter((x) => x.telefono === ROSA);
  assert.equal(o.estado, 'agendada');
  assert.ok(avisos.some((a) => /Rosa Pérez Soto agendó \(invitación a comenzar\)/.test(a)));
});

test('un lead nuevo no es paciente y paga la primera consulta', async () => {
  const LEAD = '56922223333';
  llega(LEAD, 'hola, me sangran las encías');
  guion = [
    (req) => {
      assert.match(req.system.at(-1).text, /lead nuevo/);
      assert.doesNotMatch(req.system.at(-1).text, /Orden abierta/);
      return responde(texto('¡Hola! ¿Cómo estás? Soy el asistente virtual del Dr. Adolfo 🦷'));
    },
  ];
  await procesarTurno({ telefono: LEAD });
  assert.equal(guion.length, 0);
});
