// Chat del Dr. Adolfo con su asistente: entiende órdenes en lenguaje normal ("agenda a Yasna y a Jaime")
// y las ejecuta con herramientas. Nada se envía a pacientes sin su "sí" a una propuesta que ya vio.
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { getDb, addMensaje, getHistorial, getPaciente, getPacientePorRut, buscarPacientesPorNombre, listPacientes, ordenesRecientes, citasActivasDe, ordenesPropuestas } from './db.js';
import { promptAdmin } from './prompt.js';
import { armarMensajes } from './agente.js';
import { enviarTexto } from './whatsapp.js';
import { ESTADOS, nombreCompleto, sincronizarPacientes } from './pacientes.js';
import { proponerAgenda, proponerInvitacion, enviarLote, resumenOrdenes, quien } from './ordenes.js';
import { etiquetaFechaHora, etiquetaDia } from './calendar.js';
import * as web from './web.js';
import { normalizarRut } from './util.js';
import { DateTime } from 'luxon';

let cliente;
const claude = () => (cliente ??= new Anthropic({ apiKey: config.anthropicApiKey() }));
export const _usarClienteDePruebaAdmin = (c) => (cliente = c); // solo para tests

const MAX_VUELTAS = 8;
const ultimaOrden = () => getDb().prepare('SELECT COALESCE(MAX(id), 0) AS id FROM ordenes').get().id;
const clave = (tel) => `admin:${tel}`;

const fichaCorta = (p) => ({
  telefono: p.telefono,
  nombre: nombreCompleto(p),
  estado: ESTADOS[p.estado] || p.estado || '-',
  tratamientos: p.tratamientos || '-',
  ultima_atencion: p.ultima_atencion || '-',
  citas_activas: citasActivasDe(p.telefono).map((c) => `${etiquetaFechaHora(c.inicio)} (${c.estado})`),
});

export const definiciones = [
  {
    name: 'buscar_paciente',
    description: 'Busca pacientes del Dr. Adolfo por nombre y/o apellido, RUT o teléfono. Devuelve todos los que coinciden.',
    input_schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
  },
  {
    name: 'listar_pacientes',
    description: 'Lista pacientes por estado y, opcionalmente, por un texto que aparezca en su tratamiento.',
    input_schema: {
      type: 'object',
      properties: {
        estado: { type: 'string', enum: Object.keys(ESTADOS) },
        tratamiento_contiene: { type: 'string', description: 'Opcional, ej. "periodontal" o "encías sanas"' },
      },
      required: ['estado'],
    },
  },
  {
    name: 'proponer_agenda',
    description:
      'Arma una propuesta de horas para agendar pacientes (tipo de cita: sesión de tratamiento). Los que traen fecha y hora se respetan; el resto se agenda en bloque. NO envía nada: devuelve un lote para mostrar al Dr. Adolfo.',
    input_schema: {
      type: 'object',
      properties: {
        pacientes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              telefono: { type: 'string' },
              fecha: { type: 'string', description: 'Opcional, AAAA-MM-DD' },
              hora: { type: 'string', description: 'Opcional, HH:MM' },
            },
            required: ['telefono'],
          },
        },
        desde_fecha: { type: 'string', description: 'Opcional, AAAA-MM-DD: buscar desde ese día' },
      },
      required: ['pacientes'],
    },
  },
  {
    name: 'proponer_invitacion',
    description: 'Arma una propuesta para invitar pacientes a comenzar su tratamiento (recaptura), a control, o a su primera consulta si nunca llegaron a la evaluación (primera). NO envía nada.',
    input_schema: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: ['recaptura', 'control', 'primera'] },
        telefonos: { type: 'array', items: { type: 'string' } },
      },
      required: ['tipo', 'telefonos'],
    },
  },
  {
    name: 'enviar_propuesta',
    description: 'Envía una propuesta que el Dr. Adolfo ya vio y aprobó con un "sí" en un mensaje nuevo.',
    input_schema: { type: 'object', properties: { lote: { type: 'string' } }, required: ['lote'] },
  },
  {
    name: 'ver_horas_libres',
    description: 'Horas libres del Dr. Adolfo en la agenda de Albar (bloques de 1 hora, para sesión o primera consulta), un día por línea.',
    input_schema: {
      type: 'object',
      properties: {
        desde_fecha: { type: 'string', description: 'Opcional, AAAA-MM-DD' },
        dias: { type: 'integer', description: 'Cuántos días con horas mostrar, máximo 7. Por defecto 5.' },
      },
    },
  },
  {
    name: 'estado_ordenes',
    description: 'Cómo van las órdenes de los últimos días: quién confirmó, quién no va, quién no ha respondido.',
    input_schema: { type: 'object', properties: { dias: { type: 'integer', description: 'Por defecto 14' } } },
  },
];

export async function ejecutar(nombre, input, turno) {
  switch (nombre) {
    case 'buscar_paciente': {
      await sincronizarPacientes({ siPasaron: 60_000 }).catch((e) => console.error('Sincronizar pacientes:', e.message));
      const t = String(input.texto || '').trim();
      const rut = normalizarRut(t);
      const tel = web.telefonoWa(t);
      let lista = [];
      if (rut) lista = [getPacientePorRut(rut)].filter(Boolean);
      else if (/^569\d{8}$/.test(tel)) lista = [getPaciente(tel)].filter(Boolean);
      else lista = buscarPacientesPorNombre(t);
      if (!lista.length) return { resultado: 'No encontré a nadie con eso en la lista de pacientes.' };
      return { pacientes: lista.slice(0, 10).map(fichaCorta), total: lista.length };
    }
    case 'listar_pacientes': {
      const texto = String(input.tratamiento_contiene || '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase();
      const lista = listPacientes().filter(
        (p) =>
          p.estado === input.estado &&
          (!texto || String(p.tratamientos || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(texto))
      );
      return { total: lista.length, pacientes: lista.map((p) => ({ telefono: p.telefono, nombre: nombreCompleto(p), tratamientos: p.tratamientos || '-' })) };
    }
    case 'proponer_agenda': {
      const pedidos = (input.pacientes || []).map((x) => ({ ...x, telefono: web.telefonoWa(x.telefono) }));
      const desconocidos = pedidos.filter((x) => !getPaciente(x.telefono));
      if (desconocidos.length) return { error: `Estos teléfonos no están en la lista de pacientes: ${desconocidos.map((x) => x.telefono).join(', ')}. Búscalos con buscar_paciente.` };
      const r = await proponerAgenda(pedidos, { desde: input.desde_fecha || '' });
      return { ...r, siguiente_paso: 'Muéstrale la propuesta (un día por línea) y pregunta "¿Envío?". No la envíes en este turno.' };
    }
    case 'proponer_invitacion': {
      const tels = (input.telefonos || []).map(web.telefonoWa).filter((t) => getPaciente(t));
      if (!tels.length) return { error: 'Ninguno de esos teléfonos está en la lista de pacientes.' };
      const r = proponerInvitacion(input.tipo, tels);
      return { ...r, siguiente_paso: `Dile que vas a escribirle a ${r.cantidad} paciente(s), muestra los nombres y pregunta "¿Envío?". No la envíes en este turno.` };
    }
    case 'enviar_propuesta':
      return enviarLote(String(input.lote || ''), { hastaId: turno.ultimaOrdenPrevia });
    case 'ver_horas_libres': {
      const dias = await web.horas(config.tratamientoSesion, {
        profesionalId: config.profesionalId,
        desde: input.desde_fecha || '',
        dias: Math.min(7, Math.max(1, Number(input.dias) || 5)),
      });
      if (!dias.length) return { resultado: 'No hay horas libres en los próximos días.' };
      const texto = dias
        .map((d) => `${etiquetaDia(DateTime.fromISO(d.fecha, { zone: 'America/Santiago' }))}: ${d.horas.join(', ')}`)
        .join('\n');
      return { horas: texto, instruccion: 'Muéstraselas tal cual, un día por línea.' };
    }
    case 'estado_ordenes':
      return { resumen: resumenOrdenes(ordenesRecientes(input.dias || 14)) };
    default:
      return { error: `Herramienta desconocida: ${nombre}` };
  }
}

/** Procesa un mensaje del Dr. Adolfo y le responde por WhatsApp. */
export async function procesarAdmin(telefono, texto) {
  // Lo que se proponga desde aquí en adelante no se puede enviar en este mismo turno
  const turno = { telefono, ultimaOrdenPrevia: ultimaOrden() };
  addMensaje(clave(telefono), 'user', texto);
  const mensajes = armarMensajes(getHistorial(clave(telefono), 20));
  const ahora = DateTime.now().setZone('America/Santiago').setLocale('es-CL').toFormat("cccc d 'de' LLLL yyyy, HH:mm");
  // La propuesta que está esperando su sí (si hay): así no se arma otra de nuevo en cada mensaje
  const pendientes = ordenesPropuestas();
  const pendiente = pendientes.length
    ? `PROPUESTA PENDIENTE (lote ${pendientes.at(-1).lote}), ya mostrada al Dr.: ${pendientes.filter((o) => o.lote === pendientes.at(-1).lote).map((o) => `${quien(o.telefono)}${o.fecha ? ' ' + o.fecha + ' ' + o.hora : ''} (${o.tipo})`).join('; ')}. ` +
      'Si dice que sí o que la envíes, llama enviar_propuesta con ESE lote; no armes una nueva. Arma una nueva solo si pide cambiarla.'
    : 'No hay propuestas pendientes.';
  const system = [
    { type: 'text', text: promptAdmin, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Ahora: ${ahora} (hora de Chile).\n${pendiente}` },
  ];

  let textoFinal = '';
  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r = await claude().messages.create({ model: config.model, max_tokens: 1024, system, tools: definiciones, messages: mensajes });
    const usos = r.content.filter((b) => b.type === 'tool_use');
    if (r.stop_reason !== 'tool_use' || !usos.length) {
      textoFinal = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      break;
    }
    mensajes.push({ role: 'assistant', content: r.content });
    const resultados = [];
    for (const u of usos) {
      let salida;
      try {
        salida = await ejecutar(u.name, u.input || {}, turno);
      } catch (e) {
        console.error(`Herramienta admin ${u.name} falló:`, e);
        salida = { error: `Falló ${u.name}: ${e.message}` };
      }
      console.log(`[admin] ${u.name}`, JSON.stringify(u.input), '→', JSON.stringify(salida).slice(0, 300));
      resultados.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(salida), is_error: Boolean(salida?.error) });
    }
    mensajes.push({ role: 'user', content: resultados });
  }

  const respuesta = textoFinal.replace(/\*\*(.+?)\*\*/g, '$1') || 'Listo.';
  await enviarTexto(telefono, respuesta);
  addMensaje(clave(telefono), 'assistant', respuesta);
  return respuesta;
}
