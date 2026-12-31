// Canal de Instagram: los DMs llegan como contactos "ig:<id>", Mariana conversa igual,
// y para agendar pide el WhatsApp (ahí van la confirmación y el recordatorio). Datos sintéticos.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DRY_RUN = 'true';
process.env.DB_FILE = ':memory:';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test';
process.env.WHATSAPP_TOKEN = 'test';
process.env.WHATSAPP_VERIFY_TOKEN = 'token';
process.env.INSTAGRAM_TOKEN = 'ig-token';
process.env.ESPERA_ECO_IG_MS = '0';
process.env.ESPERA_MS = '60000'; // que el webhook no dispare a Claude en estos tests
process.env.ADMIN_PHONES = '56987423993';
process.env.ALBAR_WEB_URL = 'https://web.test/';
process.env.BOT_API_SECRET = 'secreto-de-prueba-123456';
delete process.env.MODO_PRUEBA; // modo prueba encendido

const { DateTime } = await import('luxon');
const db = await import('../src/db.js');
const ig = await import('../src/instagram.js');
const control = await import('../src/control.js');
const { crearApp } = await import('../src/index.js');
const { comandoAdmin } = await import('../src/admin.js');
const { enviar, enviarPlantillaRegistrada } = await import('../src/salida.js');
const { procesarTurno, _usarClienteDePrueba } = await import('../src/agente.js');
const { seguimientos } = await import('../src/programador.js');

const ADMIN = '56987423993';
const IG = 'ig:17841400000000001';
const WA = '56955556666';
const manana = DateTime.now().setZone('America/Santiago').plus({ days: 1 }).toISODate();

const salidasIG = [];
const salidasWA = [];
const avisos = [];
console.log = (...a) => {
  if (a[0] === '[AVISO ADMIN]') avisos.push(String(a[1]));
  else if (a[0] === '[DRY_RUN → Instagram]') salidasIG.push(JSON.parse(a[1]));
  else if (a[0] === '[DRY_RUN → WhatsApp]') salidasWA.push(JSON.parse(a[1]));
};
console.warn = () => {};

// Web Albar simulada
const llamadas = [];
const reserva = () => ({
  id: 'web-ig-1', estado: 'pendiente_pago', tratamientoId: 'primera-consulta', tratamiento: 'Primera consulta',
  profesionalId: 'adolfo', profesional: 'Dr. Adolfo Montenegro', fecha: manana, inicio: '15:00', fin: '16:00',
  precio: 25000, abono: 25000, nombre: 'Daniela Fuentes Mora', telefono: '+56 9 5555 6666', correo: 'dani@correo.test',
  origen: 'whatsapp', venceEn: DateTime.now().plus({ minutes: 60 }).toISO(), asistenciaConfirmada: false, tipo: 'paciente',
});
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.hostname === '127.0.0.1') return fetchOriginal(url, opts);
  llamadas.push({ metodo: opts.method, ruta: u.pathname + u.search, cuerpo: opts.body && JSON.parse(opts.body) });
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  if (u.pathname === '/api/bot/catalogo')
    return json({
      pagosOnline: true,
      tratamientos: [{ id: 'primera-consulta', nombre: 'Primera consulta', categoria: 'evaluacion', descripcion: '', precio: 25000, precioDesde: false, duracionMin: 60, cobroOnline: 25000, profesionales: ['adolfo'] }],
      profesionales: [{ id: 'adolfo', nombre: 'Dr. Adolfo Montenegro' }],
    });
  if (u.pathname === '/api/bot/pacientes') return json({ pacientes: [] });
  if (u.pathname === '/api/bot/horas') return json({ dias: [{ fecha: manana, horas: ['15:00', '16:00'] }] });
  if (u.pathname === '/api/bot/reservas' && opts.method === 'POST') return json({ booking: reserva(), payUrl: 'https://pago.test/ig' }, 201);
  return json({ error: 'no simulado' }, 404);
};

// Claude simulado
let guion = [];
_usarClienteDePrueba({ messages: { create: async (req) => { const p = guion.shift(); assert.ok(p, 'Claude llamado de más'); return p(req); } } });
const usar = (name, input) => ({ type: 'tool_use', id: 't' + Math.random(), name, input });
const responde = (...content) => ({ content, stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn' });
const texto = (t) => ({ type: 'text', text: t });
const resultado = (req) => JSON.parse(req.messages.at(-1).content.filter((b) => b.type === 'tool_result').at(-1).content);

const webhook = (mensajes, cuenta = '17841499999999999') => ({
  object: 'instagram',
  entry: [{ id: cuenta, time: Date.now(), messaging: mensajes }],
});

test('lee el webhook de Instagram: texto, botón, audio, foto, eco y anuncio', () => {
  const evs = ig.parsearWebhookIG(
    webhook([
      { sender: { id: '17841400000000001' }, recipient: { id: '17841499999999999' }, message: { mid: 'm1', text: 'Hola, vi su anuncio', referral: { ad_id: '123', source: 'ADS', ads_context_data: { ad_title: 'Encías sanas' } } } },
      { sender: { id: '17841400000000001' }, recipient: { id: '17841499999999999' }, message: { mid: 'm2', text: 'Confirmo', quick_reply: { payload: 'conf_3' } } },
      { sender: { id: '17841400000000001' }, recipient: { id: '17841499999999999' }, message: { mid: 'm3', attachments: [{ type: 'audio', payload: { url: 'https://cdn.test/a.mp4' } }] } },
      { sender: { id: '17841400000000001' }, recipient: { id: '17841499999999999' }, message: { mid: 'm4', attachments: [{ type: 'image', payload: { url: 'https://cdn.test/f.jpg' } }] } },
      { sender: { id: '17841499999999999' }, recipient: { id: '17841400000000001' }, message: { mid: 'm5', text: 'Te respondo yo', is_echo: true } },
      { sender: { id: '17841400000000001' }, recipient: { id: '17841499999999999' }, read: { mid: 'm5' } },
    ])
  );
  assert.equal(evs.length, 5, 'las lecturas no son mensajes');
  assert.deepEqual([evs[0].telefono, evs[0].texto, evs[0].canal, evs[0].referral.headline], [IG, 'Hola, vi su anuncio', 'instagram', 'Encías sanas']);
  assert.equal(evs[1].botonId, 'conf_3');
  assert.deepEqual([evs[2].clase, evs[2].media.url], ['audio', 'https://cdn.test/a.mp4']);
  assert.equal(evs[3].clase, 'image');
  assert.deepEqual([evs[4].tipo, evs[4].telefono], ['eco', IG], 'el eco es del chat con la persona, no de la cuenta');
  assert.deepEqual(ig.parsearWebhookIG({ object: 'whatsapp_business_account', entry: [] }), []);
});

test('parte los mensajes largos en trozos de 1000 caracteres', () => {
  const largo = Array.from({ length: 30 }, (_, i) => `Línea ${i} ` + 'x'.repeat(60)).join('\n');
  const partes = ig.partir(largo);
  assert.ok(partes.length > 1);
  assert.ok(partes.every((p) => p.length <= 1000));
  assert.equal(partes.join('\n'), largo);
});

test('modo prueba también vale en Instagram; el Dr. autoriza con "prueba ig:<id>"', async () => {
  await assert.rejects(() => enviar(IG, 'hola'), /modo prueba/);
  assert.equal(salidasIG.length, 0);
  await comandoAdmin(ADMIN, `prueba ${IG}`);
  assert.equal(control.puedeHablarCon(IG), true);
  assert.match(salidasWA.filter((s) => s.to === ADMIN).at(-1).text.body, /📸 Instagram ig:17841400000000001 autorizado/);
  await enviar(IG, 'hola 👋');
  assert.deepEqual(salidasIG.at(-1).body, { recipient: { id: '17841400000000001' }, message: { text: 'hola 👋' } });
  assert.equal(salidasIG.at(-1).ruta, 'me/messages');
});

test('webhook de Instagram: verificación y mensajes entrantes', async () => {
  const servidor = crearApp().listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}`;
  try {
    const v = await fetch(`${base}/webhook/instagram?hub.mode=subscribe&hub.verify_token=token&hub.challenge=abc123`);
    assert.equal(await v.text(), 'abc123');
    const mal = await fetch(`${base}/webhook/instagram?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=x`);
    assert.equal(mal.status, 403);

    const r = await fetch(`${base}/webhook/instagram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(webhook([{ sender: { id: '17841400000000777' }, recipient: { id: '17841499999999999' }, message: { mid: 'mx1', text: 'Hola, ¿precio de la evaluación?' } }])),
    });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 200));
    assert.match(db.getHistorial('ig:17841400000000777', 5).map((m) => m.texto).join('\n'), /precio de la evaluación/);
    assert.equal(avisos.filter((a) => a.includes('17841400000000777')).length, 0, 'en modo prueba no avisa por cada DM (los sigue Zolutium)');
  } finally {
    servidor.close();
  }
});

test('el Dr. respondiendo desde Instagram pausa a Mariana, pero sus propios ecos no', async () => {
  const servidor = crearApp().listen(0);
  const url = `http://127.0.0.1:${servidor.address().port}/webhook/instagram`;
  const eco = (mid, t) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(webhook([{ sender: { id: '17841499999999999' }, recipient: { id: '17841400000000001' }, message: { mid, text: t, is_echo: true } }])) });
  try {
    await enviar(IG, 'Mensaje de Mariana');
    await eco(salidasIG.at(-1) && 'eco-propio', 'Mensaje de Mariana');
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(db.getContacto(IG).pausado_hasta, null, 'su propio mensaje no la pausa');

    db.updateContacto(IG, { ultimo_entrante: new Date(Date.now() - 600e3).toISOString() });
    await eco('eco-dr', 'Hola, soy el Dr. Adolfo');
    await new Promise((res) => setTimeout(res, 100));
    assert.ok(db.getContacto(IG).pausado_hasta, 'el Dr. escribió a mano: se pausa');
    db.updateContacto(IG, { pausado_hasta: null });
  } finally {
    servidor.close();
  }
});

test('la respuesta automática del anuncio no pausa a Mariana: queda como contexto y ella sigue', async () => {
  const servidor = crearApp().listen(0);
  const url = `http://127.0.0.1:${servidor.address().port}/webhook/instagram`;
  const LEAD = 'ig:17841400000000077';
  const post = (m) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(webhook([m])) });
  try {
    db.addMensaje(LEAD, 'user', 'Hola! quiero agendar una hora de evaluación');
    db.updateContacto(LEAD, { ultimo_entrante: new Date(Date.now() - 3600e3).toISOString() });
    await post({ sender: { id: '17841499999999999' }, recipient: { id: '17841400000000077' }, message: { mid: 'eco-anuncio', text: '¡Hola! Soy el Dr. Adolfo, periodoncista (c) 😊 Para prepararte bien la hora, cuéntame: ¿cuál es la molestia principal?', is_echo: true } });
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(db.getContacto(LEAD).pausado_hasta, null, 'no se pausa');
    assert.match(db.getHistorial(LEAD).at(-1).texto, /^\[Respuesta automática del anuncio/);

    // Un mensaje viejo mal marcado como "del Dr." se repara al arrancar y Mariana retoma
    const LEAD2 = 'ig:17841400000000078';
    db.addMensaje(LEAD2, 'user', 'Hola! quiero agendar');
    db.addMensaje(LEAD2, 'assistant', '[Respondió el Dr. Adolfo personalmente] ¡Hola! Soy el Dr. Adolfo, periodoncista (c) cuéntame');
    db.addMensaje(LEAD2, 'user', 'Sangrado de encías.');
    db.updateContacto(LEAD2, { pausado_hasta: new Date(Date.now() + 10 * 3600e3).toISOString() });
    const { repararPausasPorAnuncio } = await import('../src/index.js');
    assert.ok(repararPausasPorAnuncio().includes(LEAD2));
    assert.equal(db.getContacto(LEAD2).pausado_hasta, null, 'vuelve con Mariana');
  } finally {
    servidor.close();
  }
});

test('agenda por Instagram: pide el WhatsApp, lo vincula y reserva con ese teléfono', async () => {
  const llega = (t) => { db.addMensaje(IG, 'user', t); db.updateContacto(IG, { ultimo_entrante: new Date().toISOString(), nombre_whatsapp: 'Dani' }); };

  llega('quiero agendar mañana a las 15');
  guion = [
    (req) => {
      assert.match(req.system[2].text, /Canal: INSTAGRAM/);
      assert.match(req.system[2].text, /Su WhatsApp: falta/);
      return responde(usar('reservar_hora', { tratamiento_id: 'primera-consulta', fecha: manana, hora: '15:00' }));
    },
    (req) => {
      assert.match(resultado(req).siguiente_paso, /número de WhatsApp/);
      return responde(texto('¡Perfecto! Para reservar necesito tu nombre completo, correo y tu WhatsApp 🙌'));
    },
  ];
  await procesarTurno({ telefono: IG });
  assert.match(salidasIG.at(-1).body.message.text, /tu WhatsApp/);

  llega('Daniela Fuentes Mora, dani@correo.test, 9 5555 6666');
  guion = [
    () => responde(usar('guardar_datos_paciente', { nombre_completo: 'Daniela Fuentes Mora', correo: 'dani@correo.test', telefono: '9 5555 6666' })),
    () => responde(usar('reservar_hora', { tratamiento_id: 'primera-consulta', fecha: manana, hora: '15:00' })),
    (req) => {
      assert.match(resultado(req).siguiente_paso, /https:\/\/pago\.test\/ig/);
      return responde(texto('Listo, paga aquí:\nhttps://pago.test/ig'));
    },
  ];
  await procesarTurno({ telefono: IG });

  assert.equal(db.getContacto(IG).wa, WA);
  assert.equal(db.getContacto(WA).ig, IG, 'su WhatsApp queda vinculado a este chat');
  assert.equal(db.getContacto(WA).nombre_completo, 'Daniela Fuentes Mora');
  const post = llamadas.find((l) => l.ruta === '/api/bot/reservas');
  assert.equal(post.cuerpo.phone, '+56 9 5555 6666', 'en Albar queda su teléfono real');
  const [cita] = db.citasActivasDe(IG);
  assert.equal(cita.web_id, 'web-ig-1');
  assert.equal(db.citasActivasVinculadas(WA).length, 1, 'si después escribe por WhatsApp, Mariana ve su cita');
});

test('fuera de las 24 h de Instagram, las plantillas le llegan por WhatsApp', async () => {
  await comandoAdmin(ADMIN, `prueba ${WA}`);
  const antes = salidasWA.length;
  await enviarPlantillaRegistrada(IG, 'recordatorio_cita', ['Daniela', 'mañana 15:00'], '[Recordatorio] mañana 15:00');
  const tpl = salidasWA.slice(antes).find((s) => s.type === 'template');
  assert.equal(tpl.to, WA);
  assert.equal(tpl.template.name, 'recordatorio_cita');
  assert.match(db.getHistorial(IG, 50).map((m) => m.texto).join('\n'), /\[Recordatorio\]/);

  const sinWa = 'ig:17841400000000002';
  await comandoAdmin(ADMIN, `prueba ${sinWa}`);
  await assert.rejects(() => enviarPlantillaRegistrada(sinWa, 'seguimiento', ['x'], 'x'), /template/);
});

test('seguimiento por Instagram: tres toques dentro de las 24 h', async () => {
  const lead = 'ig:17841400000000003';
  await comandoAdmin(ADMIN, `prueba ${lead}`);
  const ahora = DateTime.now().setZone('America/Santiago').set({ hour: 12, minute: 0 });
  db.addMensaje(lead, 'user', 'hola, ¿cuánto vale?');
  db.updateContacto(lead, {
    estado: 'conversando', motivo: 'evaluación',
    ultimo_entrante: ahora.minus({ hours: 1.5 }).toUTC().toISO(),
    ultimo_saliente: ahora.minus({ hours: 1.4 }).toUTC().toISO(),
  });
  const antes = salidasIG.length;
  await seguimientos(ahora);
  const nuevo = salidasIG.slice(antes).find((s) => s.body.recipient.id === '17841400000000003');
  assert.ok(nuevo, 'manda el seguimiento por Instagram');
  assert.match(nuevo.body.message.text, /primera consulta/);
  assert.equal(db.getContacto(lead).seguimientos_enviados, 1);
  assert.notEqual(db.getContacto(lead).estado, 'perdido', 'quedan toques');
  const despues = salidasIG.length;
  await seguimientos(ahora.plus({ minutes: 1 }));
  assert.equal(salidasIG.slice(despues).filter((s) => s.body.recipient.id === '17841400000000003').length, 0, 'no manda el segundo de inmediato');

  // Pasadas las 24 h ya no se le puede escribir: queda perdido sin mandar nada
  db.updateContacto(lead, { ultimo_entrante: ahora.minus({ hours: 25 }).toUTC().toISO(), ultimo_saliente: ahora.minus({ hours: 24 }).toUTC().toISO() });
  const d2 = salidasIG.length;
  await seguimientos(ahora);
  assert.equal(salidasIG.length, d2);
  assert.equal(db.getContacto(lead).estado, 'perdido');
});

