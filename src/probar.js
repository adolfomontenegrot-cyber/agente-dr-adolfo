// Chatea con el bot en la terminal, sin WhatsApp ni Google Calendar (solo necesitas ANTHROPIC_API_KEY).
// Uso:  npm run probar
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

process.env.DRY_RUN = 'true';
process.env.MODO_CHAT = 'true';
process.env.DB_FILE ||= ':memory:';
process.env.WHATSAPP_PHONE_NUMBER_ID ||= 'prueba';
process.env.WHATSAPP_TOKEN ||= 'prueba';

const { addMensaje, updateContacto, getContacto } = await import('./db.js');
const { procesarTurno } = await import('./agente.js');

const TEL = '56900000000';
updateContacto(TEL, { nombre_whatsapp: 'Paciente de prueba' });
const rl = readline.createInterface({ input, output });
console.log('Escribe como si fueras un paciente. "salir" para terminar. "/foto" simula que mandas un comprobante.\n');

while (true) {
  const t = (await rl.question('\n🧑 ')).trim();
  if (!t) continue;
  if (t === 'salir') break;
  const esFoto = t.startsWith('/foto');
  addMensaje(TEL, 'user', esFoto ? '[Envió una imagen] ' + t.slice(5).trim() : t);
  updateContacto(TEL, { ultimo_entrante: new Date().toISOString() });
  // Comprobante de mentira: una imagen PNG de 1x1 (Claude verá que no se lee monto)
  const adjuntos = esFoto
    ? [{ mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }]
    : [];
  try {
    await procesarTurno({ telefono: TEL, adjuntos });
  } catch (e) {
    console.error('Error:', e.message);
  }
  const c = getContacto(TEL);
  console.log(`   · estado=${c.estado} calificación=${c.calificacion || '-'} motivo=${c.motivo || '-'}`);
}
rl.close();
