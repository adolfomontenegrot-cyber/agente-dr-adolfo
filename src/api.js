// API para el panel de la web Albar (página "Asistente WhatsApp"): ver órdenes, proponer y enviar.
// Protegida con la misma clave que la API del bot (BOT_API_SECRET).
import crypto from 'node:crypto';
import express from 'express';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';
import { ordenesRecientes, getPaciente, getHistorial } from './db.js';
import { ESTADOS_ORDEN, proponerAgenda, proponerInvitacion, enviarLote, quien } from './ordenes.js';
import { sincronizarPacientes } from './pacientes.js';
import { etiquetaDia } from './calendar.js';
import { telefonoWa } from './web.js';
import { ETAPAS, listarLeads, conversacion, marianaCon, editarLead, mensajeDelDoctor } from './crm.js';
import { getDb } from './db.js';

function autorizado(req) {
  let secreto = '';
  try {
    secreto = config.botApiSecret().trim();
  } catch {
    return false;
  }
  if (secreto.length < 16) return false;
  const recibido = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const a = crypto.createHash('sha256').update(recibido).digest();
  const b = crypto.createHash('sha256').update(secreto).digest();
  return crypto.timingSafeEqual(a, b);
}

const cuando = (o) => (o.fecha ? `${etiquetaDia(DateTime.fromISO(o.fecha, { zone: negocio.zonaHoraria }))} ${o.hora || ''}`.trim() : '');
const ultimaRespuesta = (tel) => (getHistorial(tel, 10).filter((m) => m.rol === 'user').at(-1)?.texto || '').slice(0, 90);

export function rutasApi(app) {
  const r = express.Router();
  r.use((req, res, next) => (autorizado(req) ? next() : res.status(401).json({ error: 'No autorizado.' })));

  r.get('/ordenes', (req, res) => {
    const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 30));
    const ordenes = ordenesRecientes(dias)
      .filter((o) => !['descartada', 'propuesta'].includes(o.estado))
      .map((o) => ({
        id: o.id, lote: o.lote, telefono: o.telefono, paciente: quien(o.telefono), tipo: o.tipo, cuando: cuando(o),
        estado: o.estado, estadoTexto: ESTADOS_ORDEN[o.estado] || o.estado, detalle: o.detalle || '', creado: o.creado,
        ultimaRespuesta: ultimaRespuesta(o.telefono),
      }));
    res.json({ ordenes });
  });

  r.post('/ordenes/proponer', async (req, res) => {
    try {
      const tipo = String(req.body?.tipo || '');
      const telefonos = [...new Set((req.body?.telefonos || []).map(telefonoWa))].filter((t) => /^569\d{8}$/.test(t));
      if (!telefonos.length) return res.status(400).json({ error: 'No llegó ningún celular válido.' });
      await sincronizarPacientes().catch((e) => console.error('Sincronizar pacientes:', e.message));
      const desconocidos = telefonos.filter((t) => !getPaciente(t));
      if (desconocidos.length) return res.status(400).json({ error: `Estos celulares no están en la lista de pacientes: ${desconocidos.join(', ')}` });
      if (tipo === 'agenda') return res.json(await proponerAgenda(telefonos.map((telefono) => ({ telefono }))));
      if (['recaptura', 'control', 'primera'].includes(tipo)) return res.json(proponerInvitacion(tipo, telefonos));
      res.status(400).json({ error: 'El tipo debe ser agenda, recaptura, control o primera.' });
    } catch (e) {
      console.error('API proponer', e);
      res.status(500).json({ error: e.message });
    }
  });

  r.post('/ordenes/enviar', async (req, res) => {
    try {
      const r1 = await enviarLote(String(req.body?.lote || ''));
      res.status(r1.error ? 400 : 200).json(r1);
    } catch (e) {
      console.error('API enviar', e);
      res.status(500).json({ error: e.message });
    }
  });

  // ---- CRM (pestaña Leads del panel)
  const claveValida = (k) => /^(ig:\d{5,30}|\d{8,15})$/.test(String(k || ''));
  r.get('/crm/leads', (req, res) => {
    const dias = Math.min(365, Math.max(1, Number(req.query.dias) || 60));
    res.json({ etapas: ETAPAS, leads: listarLeads({ dias }) });
  });
  r.get('/crm/conversacion', (req, res) => {
    const clave = String(req.query.clave || '');
    if (!claveValida(clave)) return res.status(400).json({ error: 'Clave inválida.' });
    res.json({ mensajes: conversacion(clave) });
  });
  r.post('/crm/lead', (req, res) => {
    const { clave, marianaActiva, perdido, notas } = req.body || {};
    if (!claveValida(clave) || !getDb().prepare('SELECT 1 FROM contactos WHERE telefono = ?').get(clave)) return res.status(400).json({ error: 'Clave inválida.' });
    if (typeof marianaActiva === 'boolean') marianaCon(clave, marianaActiva);
    if (typeof perdido === 'boolean' || typeof notas === 'string') editarLead(clave, { perdido, notas });
    res.json({ ok: true });
  });

  r.post('/crm/enviar', async (req, res) => {
    const clave = String(req.body?.clave || '');
    const texto = String(req.body?.texto || '').trim().slice(0, 2000);
    if (!claveValida(clave) || !getDb().prepare('SELECT 1 FROM contactos WHERE telefono = ?').get(clave)) return res.status(400).json({ error: 'Clave inválida.' });
    if (!texto) return res.status(400).json({ error: 'Escribe el mensaje.' });
    try {
      res.json(await mensajeDelDoctor(clave, texto));
    } catch (e) {
      console.error('API enviar (Dr.)', clave, e.message);
      res.status(400).json({ error: e.message });
    }
  });

  app.use('/api', r);
}
