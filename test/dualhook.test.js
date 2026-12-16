import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PROVIDER = 'dualhook';
process.env.WHATSAPP_TOKEN = 'dh_live_prueba';
process.env.WHATSAPP_PHONE_NUMBER_ID = '123456';
const { enviarTexto } = await import('../src/whatsapp.js');

test('Dualhook: envía a api.dualhook.com con la clave dh_live_', async () => {
  let llamada;
  globalThis.fetch = async (url, opts) => {
    llamada = { url, opts };
    return { ok: true, json: async () => ({ messages: [{ id: 'x' }] }) };
  };
  await enviarTexto('56911112222', 'hola');
  assert.equal(llamada.url, 'https://api.dualhook.com/v25.0/123456/messages');
  assert.equal(llamada.opts.headers.Authorization, 'Bearer dh_live_prueba');
  const body = JSON.parse(llamada.opts.body);
  assert.equal(body.type, 'text');
  assert.equal(body.text.body, 'hola');
});
