import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.WHATSAPP_PROVIDER = '360dialog';
process.env.WHATSAPP_VERIFY_TOKEN = 'clave-secreta';
const { urlDescarga, webhookAutentico } = await import('../src/whatsapp.js');

test('360dialog: la descarga de archivos va por su servidor', () => {
  assert.equal(
    urlDescarga('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123&ext=456&hash=abc'),
    'https://waba-v2.360dialog.io/whatsapp_business/attachments/?mid=123&ext=456&hash=abc'
  );
});

test('360dialog: el webhook exige la clave secreta', () => {
  const req = (h) => ({ get: (n) => h[n.toLowerCase()] });
  assert.ok(webhookAutentico(req({ 'x-albar-token': 'clave-secreta' })));
  assert.ok(!webhookAutentico(req({ 'x-albar-token': 'otra' })));
  assert.ok(!webhookAutentico(req({})));
});
