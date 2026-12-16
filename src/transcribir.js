// Notas de voz → texto. Usa OpenAI (OPENAI_API_KEY) o Groq (GROQ_API_KEY), las dos con la misma API.
// Sin ninguna clave, Mariana sigue pidiendo con amabilidad que le escriban.
const proveedor = () => {
  if (process.env.OPENAI_API_KEY)
    return {
      url: 'https://api.openai.com/v1/audio/transcriptions',
      clave: process.env.OPENAI_API_KEY,
      modelo: process.env.TRANSCRIPCION_MODELO || 'gpt-4o-mini-transcribe',
    };
  if (process.env.GROQ_API_KEY)
    return {
      url: 'https://api.groq.com/openai/v1/audio/transcriptions',
      clave: process.env.GROQ_API_KEY,
      modelo: process.env.TRANSCRIPCION_MODELO || 'whisper-large-v3-turbo',
    };
  return null;
};

export const puedeTranscribir = () => Boolean(proveedor());

/** Devuelve el texto de la nota de voz, o null si no se pudo. */
export async function transcribir({ base64, mime }) {
  const p = proveedor();
  if (!p || !base64) return null;
  const tipo = (mime || 'audio/ogg').split(';')[0];
  const ext = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'm4a', 'audio/amr': 'amr', 'audio/webm': 'webm' }[tipo] || 'ogg';
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(base64, 'base64')], { type: tipo }), `nota.${ext}`);
  form.append('model', p.modelo);
  form.append('language', 'es');
  form.append('prompt', 'Paciente chileno hablando con la asistente de una consulta dental: encías, periodoncia, limpieza, evaluación, hora, agenda.');
  const r = await fetch(p.url, { method: 'POST', headers: { Authorization: `Bearer ${p.clave}` }, body: form });
  if (!r.ok) throw new Error(`Transcripción ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  return (data.text || '').trim() || null;
}
