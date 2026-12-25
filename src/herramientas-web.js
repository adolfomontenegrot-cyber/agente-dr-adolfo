// Herramientas del agente cuando agenda en la web Albar (modo web).
import { DateTime } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';
import { getContacto, updateContacto, crearCita, getCita, updateCita, citasActivasDe, getCitaPorWebId, ordenDeCita as getCitaOrden, clavesVinculadas, citasActivasVinculadas } from './db.js';
import { etiquetaDia, etiquetaFechaHora } from './calendar.js';
import { enviar, avisarAdmin, enviarPlantillaRegistrada, enviarUbicacion } from './salida.js';
import { esInstagram } from './instagram.js';
import { soloDigitos } from './util.js';
import { normalizarRut, plata, correoValido, normalizarFechaNacimiento } from './util.js';
import * as web from './web.js';
import { definiciones as defsBase, ejecutar as ejecutarBase } from './herramientas.js';
import { ordenarParaPaciente, datosDeAgenda } from './bloques.js';
import { responderOrden, citaDeOrdenConfirmada, invitacionAgendada } from './ordenes.js';

const ZONA = negocio.zonaHoraria;
const desdeBase = new Set(['actualizar_lead', 'derivar_a_humano']);

export const definiciones = [
  {
    name: 'buscar_horas',
    description:
      'Busca horas libres en la agenda de la clínica para un tratamiento del catálogo. Úsala SIEMPRE antes de ofrecer horarios; nunca inventes horas.',
    input_schema: {
      type: 'object',
      properties: {
        tratamiento_id: { type: 'string', description: 'id del tratamiento, tal como aparece en el catálogo' },
        profesional_id: { type: 'string', description: 'Opcional: id del profesional si el paciente pidió a alguien en particular' },
        desde_fecha: { type: 'string', description: 'Opcional, AAAA-MM-DD, si pide un día o semana específica' },
      },
      required: ['tratamiento_id'],
    },
  },
  {
    name: 'reservar_hora',
    description:
      'Reserva la hora que el paciente eligió. Si aún faltan datos (nombre completo y correo) guarda la elección y te dice qué pedir; cuando estén, vuelve a llamarla y crea la reserva (con su link de pago si el tratamiento se cobra).',
    input_schema: {
      type: 'object',
      properties: {
        tratamiento_id: { type: 'string' },
        fecha: { type: 'string', description: 'AAAA-MM-DD' },
        hora: { type: 'string', description: 'HH:MM, una de las que entregó buscar_horas' },
        profesional_id: { type: 'string', description: 'Opcional' },
      },
      required: ['tratamiento_id', 'fecha', 'hora'],
    },
  },
  {
    name: 'guardar_datos_paciente',
    description:
      'Guarda los datos del paciente. Puedes mandar solo los que te dio; te dice cuáles faltan y si alguno viene mal escrito (ej. RUT inválido).',
    input_schema: {
      type: 'object',
      properties: {
        nombre_completo: { type: 'string' },
        rut: { type: 'string' },
        fecha_nacimiento: { type: 'string', description: 'Como la escribió el paciente, ej. 15/03/1990' },
        correo: { type: 'string' },
        telefono: { type: 'string', description: 'Solo si conversas por Instagram: su número de WhatsApp, como lo escribió (ej. 9 1234 5678)' },
      },
    },
  },
  {
    name: 'link_de_pago',
    description: 'Genera un link de pago nuevo para una reserva que sigue esperando pago (por ejemplo si el anterior venció o no le abrió).',
    input_schema: { type: 'object', properties: { cita_id: { type: 'integer' } }, required: ['cita_id'] },
  },
  {
    name: 'informar_comprobante',
    description:
      'El paciente mandó un comprobante de transferencia en vez de pagar con el link. Avisa al doctor para que lo revise; la hora NO se confirma sola.',
    input_schema: {
      type: 'object',
      properties: {
        cita_id: { type: 'integer' },
        detalle: { type: 'string', description: 'Monto, fecha, medio y n° de operación que se ven' },
      },
      required: ['cita_id', 'detalle'],
    },
  },
  {
    name: 'confirmar_asistencia',
    description: 'El paciente confirmó que va a ir a su cita (respuesta al recordatorio).',
    input_schema: { type: 'object', properties: { cita_id: { type: 'integer' } }, required: ['cita_id'] },
  },
  {
    name: 'reagendar_hora',
    description: 'Cambia una cita existente a otra hora. Primero busca horas con buscar_horas y que el paciente elija.',
    input_schema: {
      type: 'object',
      properties: { cita_id: { type: 'integer' }, fecha: { type: 'string' }, hora: { type: 'string' } },
      required: ['cita_id', 'fecha', 'hora'],
    },
  },
  {
    name: 'cancelar_hora',
    description: 'Cancela una cita cuando el paciente lo pide explícitamente. Antes ofrece reagendar.',
    input_schema: {
      type: 'object',
      properties: { cita_id: { type: 'integer' }, motivo: { type: 'string' } },
      required: ['cita_id'],
    },
  },
  {
    name: 'responder_orden',
    description:
      'El paciente respondió a una orden abierta del Dr. Adolfo (ver "Orden abierta" en el contexto). respuesta: "si" (puede ir / quiere agendar), "no" (no va o no quiere) u "otro_horario" (quiere otra hora).',
    input_schema: {
      type: 'object',
      properties: {
        orden_id: { type: 'integer' },
        respuesta: { type: 'string', enum: ['si', 'no', 'otro_horario'] },
      },
      required: ['orden_id', 'respuesta'],
    },
  },
  ...defsBase.filter((d) => desdeBase.has(d.name)),
];

// ----------------------------------------------------------------- Apoyo
// Para guardar la hora la web pide nombre y correo. El RUT se pide después del pago.
function datosFaltantes(c, tratamientoId) {
  const f = [];
  // Por Instagram no hay teléfono: se pide su WhatsApp para la confirmación y el recordatorio
  if (esInstagram(c.telefono) && !c.wa) f.push('número de WhatsApp (para mandarle la confirmación y el recordatorio)');
  if (!c.nombre_completo) f.push('nombre completo');
  const sinCorreoOk = tratamientoId === config.tratamientoSesion && config.correoRespaldo;
  if (!c.correo && !sinCorreoOk) f.push('correo');
  return f;
}

function citaDelPaciente(telefono, id) {
  const cita = getCita(id);
  if (!cita || !clavesVinculadas(telefono).includes(cita.telefono) || !cita.web_id) throw new Error(`No existe la cita #${id} para este paciente.`);
  return cita;
}

const telefonoLegible = (t) => (t.startsWith('569') ? `+56 9 ${t.slice(3, 7)} ${t.slice(7)}` : `+${t}`);

/** Resumen de la cita confirmada (se manda tal cual, sin pasar por Claude). */
export async function enviarConfirmacionWeb(cita) {
  const contacto = getContacto(cita.telefono);
  const nombre = (contacto.nombre_completo || contacto.nombre_whatsapp || '').split(' ')[0];
  const lineas = [
    `¡Listo${nombre ? ', ' + nombre : ''}! Tu hora quedó confirmada ✅`,
    `${cita.tipo} · ${etiquetaFechaHora(cita.inicio)}`,
    'Antes de tu hora te escribo para que me confirmes 😊',
    ...(contacto.rut ? [] : ['Para completar tu ficha, ¿cuál es tu RUT?']),
  ];
  try {
    await enviar(cita.telefono, lineas.join('\n'));
    // Justo después, el pin con el mapa (la dirección completa va en el pin)
    if (negocio.ubicacion) await enviarUbicacion(cita.telefono, negocio.ubicacion).catch((e) => console.error('Ubicación:', e.message));
  } catch (e) {
    // Agendó por Instagram y ya pasaron 24 h: la confirmación le llega a su WhatsApp por plantilla
    if (!esInstagram(cita.telefono) || !contacto.wa || !config.tplConfirmacion) throw e;
    const tipo = (negocio.tiposCita[cita.tipo]?.nombre || cita.tipo || 'hora').toLowerCase();
    await enviarPlantillaRegistrada(cita.telefono, config.tplConfirmacion, [nombre || 'hola', tipo, etiquetaFechaHora(cita.inicio)], lineas.join('\n'));
  }
  updateCita(cita.id, { confirmacion_enviada: 1 });
}

function mensajeErrorWeb(e) {
  if (e.status === 409) return 'Esa hora se acaba de ocupar. Vuelve a buscar horas y ofrece otras.';
  if (e.status === 401 || e.status === 503) return 'La agenda de la clínica no está disponible ahora. Ofrece que el doctor le escriba (derivar_a_humano).';
  return e.message;
}

async function crearEnWeb(turno, eleccion) {
  const contacto = getContacto(turno.telefono);
  const t = await web.tratamiento(eleccion.tratamiento_id);
  const nota = [
    contacto.fecha_nacimiento && `Nac. ${contacto.fecha_nacimiento}`,
    contacto.motivo && `Motivo: ${contacto.motivo}`,
    contacto.sintomas && `Clínico: ${contacto.sintomas}`,
  ]
    .filter(Boolean)
    .join(' · ');
  let r;
  try {
    r = await web.crearReserva({
      treatmentId: eleccion.tratamiento_id,
      professionalId: eleccion.profesional_id || 'any',
      date: eleccion.fecha,
      start: eleccion.hora,
      name: contacto.nombre_completo,
      phone: telefonoLegible(esInstagram(turno.telefono) ? contacto.wa : turno.telefono),
      email: contacto.correo || config.correoRespaldo,
      rut: contacto.rut,
      note: nota,
      holdMinutes: config.minutosParaPagar,
    });
  } catch (e) {
    if (e.status === 409) updateContacto(turno.telefono, { hora_elegida: null });
    return { error: mensajeErrorWeb(e) };
  }
  const b = r.booking;
  const cita = crearCita({
    telefono: turno.telefono,
    tipo: b.tratamiento,
    inicio: web.isoDe(b.fecha, b.inicio),
    fin: web.isoDe(b.fecha, b.fin),
    estado: web.estadoLocal(b),
    abono: b.abono,
    web_id: b.id,
    pay_url: r.payUrl || null,
    profesional: b.profesional,
  });
  updateContacto(turno.telefono, { hora_elegida: null, estado: 'agendado', seguimientos_enviados: 0 });
  await invitacionAgendada(turno.telefono, cita); // si venía de una invitación del Dr., queda cerrada

  if (cita.estado === 'confirmada') {
    await enviarConfirmacionWeb(cita);
    turno.confirmacionEnviada = true;
    return { cita_id: cita.id, resultado: 'Hora confirmada (no requiere pago previo). El paciente YA recibió la confirmación con el día, la hora y el mapa. No escribas nada más en este turno.' };
  }
  const minutos = Math.max(5, Math.round(DateTime.fromISO(b.venceEn).diff(DateTime.now(), 'minutes').minutes));
  return {
    cita_id: cita.id,
    resultado: `Reserva creada en la agenda (${etiquetaFechaHora(cita.inicio)}${b.profesional ? ' con ' + b.profesional : ''}), guardada ${minutos} minutos mientras paga.`,
    siguiente_paso:
      `Manda el link de pago de ${plata(b.abono)}${b.abono < b.precio ? ' (abono; el resto se paga en la consulta)' : ''} en su propia línea: ${r.payUrl} ` +
      `Dile que la hora se guarda ${minutos} minutos y que apenas pague se confirma sola y le llega la confirmación con la ubicación por aquí.`,
    tratamiento: t?.nombre,
  };
}

// --------------------------------------------------------------- Ejecutar
export async function ejecutar(nombre, input, turno) {
  if (desdeBase.has(nombre)) return ejecutarBase(nombre, input, turno);
  const tel = turno.telefono;

  switch (nombre) {
    case 'buscar_horas': {
      const t = await web.tratamiento(input.tratamiento_id);
      if (!t) return { error: 'Ese tratamiento no está en el catálogo. Usa un id del catálogo.' };
      let salida;
      try {
        const { libres, reservas } = await datosDeAgenda(t.id, { desde: input.desde_fecha || '', dias: 7 });
        salida = ordenarParaPaciente(libres, reservas, t.duracionMin, { porDia: 2, maxDias: negocio.maxDiasAOfrecer }).map((d) => ({
          fecha: d.fecha,
          etiqueta: etiquetaDia(DateTime.fromISO(d.fecha, { zone: ZONA })),
          horas: d.horas.map((h) => h.hora),
          pegada_a_otro_paciente: d.horas[0]?.pegada || false,
        }));
      } catch (e) {
        return { error: mensajeErrorWeb(e) };
      }
      updateContacto(tel, { ultimos_horarios: JSON.stringify({ tratamiento_id: t.id, dias: salida }) });
      if (!salida.length) return { resultado: 'No hay horas libres en ese rango. Ofrece buscar otra semana o derivar a humano.' };
      return {
        tratamiento: t.nombre,
        dias: salida,
        instruccion: 'Los días vienen ordenados por conveniencia para el Dr. Adolfo. Ofrece TRES días, uno por línea, con la primera hora de cada uno de los tres primeros días. Si hay menos días, ofrece los que haya (con sus dos horas). No agregues otras.',
      };
    }

    case 'reservar_hora': {
      const t = await web.tratamiento(input.tratamiento_id);
      if (!t) return { error: 'Ese tratamiento no está en el catálogo.' };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fecha || '') || !/^\d{2}:\d{2}$/.test(input.hora || '')) {
        return { error: 'Fecha (AAAA-MM-DD) u hora (HH:MM) inválida.' };
      }
      const activa = citasActivasVinculadas(tel).find((c) => c.web_id);
      if (activa) {
        return { error: `Ya tiene una cita activa (#${activa.id}, ${etiquetaFechaHora(activa.inicio)}, ${activa.estado}). Si quiere cambiarla usa reagendar_hora.` };
      }
      const eleccion = { tratamiento_id: t.id, fecha: input.fecha, hora: input.hora, profesional_id: input.profesional_id || null };
      const faltan = datosFaltantes(getContacto(tel), t.id);
      if (faltan.length) {
        updateContacto(tel, { hora_elegida: JSON.stringify(eleccion) });
        return {
          resultado: `Hora elegida anotada (${t.nombre}, ${etiquetaDia(DateTime.fromISO(input.fecha, { zone: ZONA }))} ${input.hora}). Todavía NO está reservada.`,
          siguiente_paso: `Pide uno por uno, en mensajes separados: ${faltan.join(', ')}. Cuando los tengas y los guardes, vuelve a llamar reservar_hora con esta misma hora.`,
        };
      }
      return crearEnWeb(turno, eleccion);
    }

    case 'guardar_datos_paciente': {
      const cambios = {};
      const problemas = [];
      if (input.nombre_completo) {
        const n = input.nombre_completo.trim().replace(/\s+/g, ' ');
        if (n.split(' ').length < 2) problemas.push('el nombre debe incluir al menos un apellido');
        else cambios.nombre_completo = n;
      }
      if (input.rut) {
        const r = normalizarRut(input.rut);
        if (!r) problemas.push(`el RUT "${input.rut}" no es válido (revisa el dígito verificador)`);
        else cambios.rut = r;
      }
      if (input.fecha_nacimiento) {
        const f = normalizarFechaNacimiento(input.fecha_nacimiento);
        if (!f) problemas.push(`no entendí la fecha de nacimiento "${input.fecha_nacimiento}" (formato dd/mm/aaaa)`);
        else cambios.fecha_nacimiento = f;
      }
      if (input.correo) {
        if (!correoValido(input.correo)) problemas.push(`el correo "${input.correo}" no parece válido`);
        else cambios.correo = input.correo.trim().toLowerCase();
      }
      if (input.telefono && esInstagram(tel)) {
        let t = soloDigitos(input.telefono);
        if (t.length === 9 && t.startsWith('9')) t = '56' + t;
        if (!/^569\d{8}$/.test(t)) problemas.push(`el número "${input.telefono}" no parece un celular chileno (9 dígitos, empieza con 9)`);
        else cambios.wa = t;
      }
      updateContacto(tel, cambios);
      if (cambios.wa) {
        // Deja vinculado su WhatsApp con este chat de Instagram, con los datos que ya dio
        const c = getContacto(tel);
        updateContacto(cambios.wa, {
          ig: tel,
          nombre_whatsapp: getContacto(cambios.wa).nombre_whatsapp || c.nombre_whatsapp || undefined,
          nombre_completo: c.nombre_completo || undefined,
          correo: c.correo || undefined,
          rut: c.rut || undefined,
        });
      }
      const contacto = getContacto(tel);
      const eleccionPrevia = contacto.hora_elegida ? JSON.parse(contacto.hora_elegida) : null;
      const faltan = datosFaltantes(contacto, eleccionPrevia?.tratamiento_id);
      const r = { guardado: Object.keys(cambios), problemas, faltan };
      if (!faltan.length && !problemas.length && contacto.hora_elegida) {
        const e = JSON.parse(contacto.hora_elegida);
        r.siguiente_paso = `Datos completos. Llama ahora reservar_hora con tratamiento_id=${e.tratamiento_id}, fecha=${e.fecha}, hora=${e.hora}${e.profesional_id ? ', profesional_id=' + e.profesional_id : ''}.`;
      }
      return r;
    }

    case 'link_de_pago': {
      const cita = citaDelPaciente(tel, input.cita_id);
      try {
        const r = await web.linkPago(cita.web_id);
        updateCita(cita.id, { pay_url: r.payUrl });
        return { link: r.payUrl, resultado: 'Link nuevo listo. Mándalo en su propia línea.' };
      } catch (e) {
        const b = e.cuerpo?.booking;
        if (b) updateCita(cita.id, { estado: web.estadoLocal(b) });
        return { error: b ? `La reserva ya no espera pago (estado: ${b.estado}). Si venció, busca horas de nuevo.` : mensajeErrorWeb(e) };
      }
    }

    case 'informar_comprobante': {
      if (!turno.tieneAdjunto) return { error: 'No llegó ninguna foto ni PDF en este mensaje. Pide que lo envíe.' };
      const cita = citaDelPaciente(tel, input.cita_id);
      const c = getContacto(tel);
      updateCita(cita.id, { comprobante: String(input.detalle).slice(0, 500) });
      await avisarAdmin(
        `🧾 Comprobante por transferencia (revisar y confirmar en el panel)\n${c.nombre_completo || c.nombre_whatsapp || ''} · +${tel}\n` +
          `${cita.tipo} · ${etiquetaFechaHora(cita.inicio)}\n${input.detalle}`
      );
      return {
        resultado:
          'Avisado al doctor. Dile que lo revisa a la brevedad y que, para dejarla confirmada al tiro, lo más rápido es pagar con el link. Ojo: la hora se libera sola si no se confirma el pago a tiempo.',
      };
    }

    case 'confirmar_asistencia': {
      const cita = citaDelPaciente(tel, input.cita_id);
      try {
        await web.confirmarAsistencia(cita.web_id);
      } catch (e) {
        return { error: mensajeErrorWeb(e) };
      }
      updateCita(cita.id, { estado: 'asistencia_confirmada' });
      await citaDeOrdenConfirmada(cita.id, { enviarConfirmacion: false });
      return { resultado: `Asistencia confirmada para ${etiquetaFechaHora(cita.inicio)}. Agradece breve.` };
    }

    case 'reagendar_hora': {
      const cita = citaDelPaciente(tel, input.cita_id);
      let r;
      try {
        r = await web.reagendar(cita.web_id, input.fecha, input.hora);
      } catch (e) {
        return { error: mensajeErrorWeb(e) };
      }
      const b = r.booking;
      const anterior = etiquetaFechaHora(cita.inicio);
      const nueva = updateCita(cita.id, {
        inicio: web.isoDe(b.fecha, b.inicio),
        fin: web.isoDe(b.fecha, b.fin),
        profesional: b.profesional,
        estado: web.estadoLocal(b),
        recordatorio_enviado: 0,
      });
      // Si la hora venía de una orden del Dr. Adolfo, elegir otra hora es confirmar
      if (getCitaOrden(nueva.id)) {
        await web.confirmarAsistencia(nueva.web_id).catch((e) => console.error('Asistencia web', e.message));
        updateCita(nueva.id, { estado: 'asistencia_confirmada' });
        await citaDeOrdenConfirmada(nueva.id);
        return { resultado: `Cita movida a ${etiquetaFechaHora(nueva.inicio)} y confirmada. El mensaje de confirmación ya se envió: no lo repitas.` };
      }
      const c = getContacto(tel);
      await avisarAdmin(`🔁 Reagendó por WhatsApp: ${c.nombre_completo || '+' + tel}\nDe ${anterior}\nA ${etiquetaFechaHora(nueva.inicio)}`);
      return { resultado: `Cita movida a ${etiquetaFechaHora(nueva.inicio)}. Si había abono, se mantiene. Confírmaselo en una línea.` };
    }

    case 'cancelar_hora': {
      const cita = citaDelPaciente(tel, input.cita_id);
      try {
        await web.cancelar(cita.web_id);
      } catch (e) {
        return { error: mensajeErrorWeb(e) };
      }
      updateCita(cita.id, { estado: 'cancelada' });
      updateContacto(tel, { estado: 'conversando' });
      const c = getContacto(tel);
      const pagada = ['confirmada', 'asistencia_confirmada'].includes(cita.estado) && cita.abono > 0;
      await avisarAdmin(
        `❌ Canceló por WhatsApp: ${c.nombre_completo || '+' + tel} · ${etiquetaFechaHora(cita.inicio)}` +
          (input.motivo ? `\nMotivo: ${input.motivo}` : '') +
          (pagada ? `\nTenía abono pagado (${plata(cita.abono)}).` : '')
      );
      return {
        resultado: 'Cita cancelada y hora liberada. Si había abono pagado, di que el doctor lo revisa. Deja la puerta abierta para reagendar.',
      };
    }

    case 'responder_orden': {
      try {
        return await responderOrden(tel, Number(input.orden_id), input.respuesta);
      } catch (e) {
        return { error: mensajeErrorWeb(e) };
      }
    }

    default:
      return { error: `Herramienta desconocida: ${nombre}` };
  }
}

export { getCitaPorWebId };
