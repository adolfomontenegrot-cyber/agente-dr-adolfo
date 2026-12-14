// Registra en 360dialog la URL del bot para recibir los mensajes.
// Uso:  npm run webhook-360 -- https://TU-APP.up.railway.app/webhook
const url = process.argv[2];
const apiKey = process.env.D360_API_KEY;
const clave = process.env.WHATSAPP_VERIFY_TOKEN;
const base = process.env.D360_BASE_URL || 'https://waba-v2.360dialog.io';

if (!url || !url.startsWith('https://')) {
  console.error('Falta la URL. Ejemplo: npm run webhook-360 -- https://tu-app.up.railway.app/webhook');
  process.exit(1);
}
if (!apiKey) {
  console.error('Falta D360_API_KEY en el .env');
  process.exit(1);
}

const body = { url };
if (clave) body.headers = { 'x-albar-token': clave }; // el bot rechaza lo que no traiga esta clave

const res = await fetch(`${base}/v1/configs/webhook`, {
  method: 'POST',
  headers: { 'D360-API-KEY': apiKey, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const texto = await res.text();
console.log(res.ok ? `✅ Webhook registrado: ${url}` : `❌ Error ${res.status}`, texto);
