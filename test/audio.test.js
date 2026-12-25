// Notas de voz: el webhook trae el audio y se transcribe con OpenAI o Groq.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_FILE = ':memory:';
process.env.MODO_PRUEBA = 'off';
process.env.OPENAI_API_KEY = 'sk-prueba';
const { parsearWebhook } = await import('../src/whatsapp.js');
const { transcribir, puedeTranscribir } = await import('../src/transcribir.js');

test('el webhook de un audio trae el id del archivo', () => {
  const [ev] = parsearWebhook({
    entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: 'a1', from: '56911112222', type: 'audio', audio: { id: 'MEDIA1', mime_type: 'audio/ogg; codecs=opus' } }] } }] }],
  });
  assert.equal(ev.clase, 'audio');
  assert.deepEqual(ev.media, { id: 'MEDIA1', mime: 'audio/ogg; codecs=opus' });
});

test('transcribe con OpenAI en español', async () => {
  assert.equal(puedeTranscribir(), true);
  let llamada;
  globalThis.fetch = async (url, opts) => {
    llamada = { url, opts };
    return { ok: true, json: async () => ({ text: ' Hola, quiero hora para una evaluación de encías ' }) };
  };
  const t = await transcribir({ base64: Buffer.from('audio').toString('base64'), mime: 'audio/ogg; codecs=opus' });
  assert.equal(t, 'Hola, quiero hora para una evaluación de encías');
  assert.equal(llamada.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(llamada.opts.headers.Authorization, 'Bearer sk-prueba');
  assert.equal(llamada.opts.body.get('language'), 'es');
  assert.equal(llamada.opts.body.get('file').name, 'nota.ogg');
});

test('un historial con un mensaje vacío no rompe la conversación', async () => {
  const { armarMensajes } = await import('../src/agente.js');
  const m = armarMensajes([
    { rol: 'user', texto: 'hola' },
    { rol: 'assistant', texto: '¿Qué necesitas?' },
    { rol: 'user', texto: '' },
    { rol: 'user', texto: 'agenda a Yasna' },
  ]);
  assert.ok(m.every((x) => String(x.content).trim()));
  assert.equal(m.at(-1).content, 'agenda a Yasna');
});
