// Herramientas que Claude puede usar durante la conversación.
import { DateTime } from 'luxon';
import { negocio } from './negocio.js';
import {
  getContacto, updateContacto, crearCita, getCita, updateCita, citasActivasDe,
} from './db.js';
import {
  horasDisponibles, horaLibre, dentroDeHorario, crearEvento, actualizarEvento, borrarEvento,
  etiquetaFechaHora, COLORES,
} from './calendar.js';
import { enviar, avisarAdmin } from './salida.js';
import { normalizarRut, plata, correoValido, normalizarFechaNacimiento } from './util.js';

const ZONA = negocio.zonaHoraria;
const TIPOS = Object.keys(negocio.tiposCita);

// ------------------------------------------------------------ Definiciones
export const definiciones = [
  {
    name: 'buscar_horas',
    description:
      'Busca horas disponibles en la agenda. Úsala SIEMPRE antes de ofrecer horarios; nunca inventes horas. Devuelve días y horas que puedes ofrecer.',
    input_schema: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: TIPOS, description: 'Tipo de cita' },
        desde_fecha: {
          type: 'string',
          description: 'Opcional, AAAA-MM-DD. Si el paciente pide un día o semana específica, busca desde esa fecha.',
        },
      },
      required: ['tipo'],
    },
  },
  {
    name: 'reservar_hora',
    description:
      'Reserva la hora que el paciente eligió (queda bloqueada en la agenda como pendiente de pago). Úsala apenas el paciente confirme un horario de los que ofreciste.',
    input_schema: {
      type: 'object',
      properties: {
        tipo: { type: 'string', enum: TIPOS },
        inicio: { type: 'string', description: 'Fecha y hora ISO exacta, tal como vino de buscar_horas' },
      },
      required: ['tipo', 'inicio'],
    },
  },
  {
    name: 'guardar_datos_paciente',
    description:
      'Guarda los datos del paciente. Puedes mandar solo los que te dio; la herramienta te dice cuáles faltan y si alguno viene mal escrito (ej. RUT inválido).',
    input_schema: {
      type: 'object',
      properties: {
        nombre_completo: { type: 'string' },
        rut: { type: 'string' },
        fecha_nacimiento: { type: 'string', description: 'Como la escribió el paciente, ej. 15/03/1990' },
        correo: { type: 'string' },
      },
    },
  },
  {
    name: 'registrar_comprobante',
    description:
      'Úsala solo cuando el paciente mandó una FOTO o PDF del comprobante de pago en su último mensaje y se ve razonable (monto y fecha). Confirma la hora y le envía al paciente el resumen de la cita automáticamente.',
    input_schema: {
      type: 'object',
      properties: {
        cita_id: { type: 'integer' },
        monto_visto: { type: 'integer', description: 'Monto que se lee en el comprobante, en pesos. 0 si no se lee.' },
        detalle: { type: 'string', description: 'Qué se ve en el comprobante: medio, fecha, nombre, n° de operación' },
      },
      required: ['cita_id', 'monto_visto', 'detalle'],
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
      properties: { cita_id: { type: 'integer' }, nuevo_inicio: { type: 'string', description: 'ISO de buscar_horas' } },
      required: ['cita_id', 'nuevo_inicio'],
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
    name: 'actualizar_lead',
    description:
      'Anota lo que sabes del paciente para calificarlo: motivo de consulta, síntomas en lenguaje clínico, calificación y notas. Úsala en cuanto aprendas algo nuevo.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string', description: 'Ej: sangrado de encías, limpieza, movilidad dental, prótesis' },
        sintomas: { type: 'string', description: 'Traducción clínica breve, ej: "recesión gingival en incisivos inferiores"' },
        calificacion: {
          type: 'string',
          enum: ['caliente', 'tibio', 'frio'],
          description: 'caliente = quiere agendar ya; tibio = interesado, con dudas; frio = solo pregunta precio / curiosidad',
        },
        notas: { type: 'string', description: 'Lo útil para el doctor: urgencia, disponibilidad, miedos, presupuesto, etc.' },
        no_interesado: { type: 'boolean', description: 'true si dijo explícitamente que no le interesa (se dejan de enviar seguimientos)' },
      },
    },
  },
  {
    name: 'derivar_a_humano',
    description:
      'Pasa la conversación al Dr. Adolfo y el bot deja de responder a este paciente. Úsala ante: urgencias, reclamos, molestia, preguntas clínicas que no puedes responder, temas de dinero fuera de lo normal, o si el paciente pide hablar con una persona.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string' },
        urgente: { type: 'boolean' },
      },
      required: ['motivo'],
    },
  },
];

// --------------------------------------------------------- Implementaciones
function tipoCfg(tipo) {
  const t = negocio.tiposCita[tipo];
  if (!t) throw new Error(`Tipo de cita desconocido: ${tipo}. Usa uno de: ${TIPOS.join(', ')}`);
  return t;
}

function datosFaltantes(c) {
  const f = [];
  if (!c.nombre_completo) f.push('nombre completo');
  if (!c.rut) f.push('RUT');
  if (!c.fecha_nacimiento) f.push('fecha de nacimiento');
  if (!c.correo) f.push('correo');
  return f;
}

function tituloEvento(cita, contacto) {
  const t = negocio.tiposCita[cita.tipo]?.nombre || cita.tipo;
  const nombre = contacto.nombre_completo || contacto.nombre_whatsapp || contacto.telefono;
  const marca = { pendiente_pago: '🟡 PENDIENTE PAGO', confirmada: '✅', asistencia_confirmada: '✅✅' }[cita.estado] || '';
  return `${marca} ${t} · ${nombre}`.trim();
}

function descripcionEvento(contacto, cita) {
  return [
    `Paciente: ${contacto.nombre_completo || contacto.nombre_whatsapp || '-'}`,
    `WhatsApp: +${contacto.telefono}`,
    `RUT: ${contacto.rut || '-'}`,
    `Nacimiento: ${contacto.fecha_nacimiento || '-'}`,
    `Correo: ${contacto.correo || '-'}`,
    `Motivo: ${contacto.motivo || '-'}`,
    `Clínico: ${contacto.sintomas || '-'}`,
    `Notas: ${contacto.notas || '-'}`,
    `Abono: ${cita.abono ? plata(cita.abono) : 'no aplica'} ${cita.comprobante ? '· comprobante: ' + cita.comprobante : ''}`,
    `Agendado por el bot de WhatsApp (cita #${cita.id})`,
  ].join('\n');
}

async function sincronizarEvento(cita) {
  const contacto = getContacto(cita.telefono);
  await actualizarEvento(cita.event_id, {
    titulo: tituloEvento(cita, contacto),
    descripcion: descripcionEvento(contacto, cita),
    colorId: COLORES[cita.estado],
  });
}

function citaDelPaciente(telefono, id) {
  const cita = getCita(id);
  if (!cita || cita.telefono !== telefono) throw new Error(`No existe la cita #${id} para este paciente.`);
  return cita;
}

// Mensaje de confirmación con todos los datos (se manda tal cual, sin pasar por Claude)
export async function enviarConfirmacion(cita) {
  const contacto = getContacto(cita.telefono);
  const t = negocio.tiposCita[cita.tipo];
  const nombre = (contacto.nombre_completo || contacto.nombre_whatsapp || '').split(' ')[0];
  const lineas = [
    `¡Listo${nombre ? ', ' + nombre : ''}! Tu hora quedó confirmada ✅`,
    `${t.nombre} · ${etiquetaFechaHora(cita.inicio)}`,
    `📍 ${negocio.direccion}`,
    t.llevar ? `${t.llevar} Un día antes te escribo para confirmar.` : 'Un día antes te escribo para confirmar.',
  ];
  await enviar(cita.telefono, lineas.join('\n'));
  updateCita(cita.id, { confirmacion_enviada: 1 });
}

export async function ejecutar(nombre, input, turno) {
  const tel = turno.telefono;
  switch (nombre) {
    case 'buscar_horas': {
      const t = tipoCfg(input.tipo);
      const dias = await horasDisponibles({ duracionMin: t.duracionMin, desdeFecha: input.desde_fecha });
      updateContacto(tel, { ultimos_horarios: JSON.stringify(dias) });
      if (!dias.length) return { resultado: 'No hay horas disponibles en ese rango. Ofrece buscar otra semana o derivar a humano.' };
      return {
        dias,
        instruccion:
          'Ofrece estas horas con un día por línea, por ejemplo "Martes 9 de diciembre: 15:00 o 16:00". No agregues otras.',
      };
    }

    case 'reservar_hora': {
      const t = tipoCfg(input.tipo);
      const inicio = DateTime.fromISO(input.inicio, { setZone: true }).setZone(ZONA);
      if (!inicio.isValid) return { error: 'Fecha inválida. Usa el ISO exacto de buscar_horas.' };
      const fueraHorario = dentroDeHorario(inicio.toISO(), t.duracionMin);
      if (fueraHorario) return { error: fueraHorario };
      const activas = citasActivasDe(tel);
      if (activas.length) {
        return {
          error: `El paciente ya tiene una cita activa (#${activas[0].id}, ${etiquetaFechaHora(activas[0].inicio)}, estado ${activas[0].estado}). Si quiere cambiarla usa reagendar_hora.`,
        };
      }
      const fin = inicio.plus({ minutes: t.duracionMin });
      if (!(await horaLibre(inicio.toISO(), fin.toISO()))) {
        return { error: 'Esa hora se acaba de ocupar. Vuelve a buscar horas y ofrece otras.' };
      }
      const estado = t.abono > 0 ? 'pendiente_pago' : 'confirmada';
      let cita = crearCita({
        telefono: tel, tipo: input.tipo, inicio: inicio.toISO(), fin: fin.toISO(), estado, event_id: null, abono: t.abono,
      });
      const contacto = getContacto(tel);
      const eventId = await crearEvento({
        titulo: tituloEvento(cita, contacto),
        descripcion: descripcionEvento(contacto, cita),
        inicio: cita.inicio,
        fin: cita.fin,
        colorId: COLORES[estado],
      });
      cita = updateCita(cita.id, { event_id: eventId });
      updateContacto(tel, { estado: 'agendado', seguimientos_enviados: 0 });

      const faltan = datosFaltantes(contacto);
      if (estado === 'confirmada') {
        if (!faltan.length) {
          await enviarConfirmacion(cita);
          turno.confirmacionEnviada = true;
          return { cita_id: cita.id, resultado: 'Hora confirmada y resumen ya enviado al paciente. No repitas los datos; solo despídete o resuelve dudas.' };
        }
        return { cita_id: cita.id, resultado: `Hora reservada. Ahora pide los datos que faltan: ${faltan.join(', ')}.` };
      }
      return {
        cita_id: cita.id,
        resultado: `Hora bloqueada como pendiente de pago (${etiquetaFechaHora(cita.inicio)}). Se libera sola si no paga en ${negocio.pago.horasParaPagar} h.`,
        siguiente_paso: faltan.length
          ? `Pide los datos en un solo mensaje: ${faltan.join(', ')}. Recién después manda el link de pago.`
          : `Ya tiene todos los datos. Manda el link de pago del abono de ${plata(t.abono)}: ${negocio.pago.linkMercadoPago} y pide que envíe foto del comprobante.`,
      };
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
      updateContacto(tel, cambios);
      const contacto = getContacto(tel);
      const faltan = datosFaltantes(contacto);
      const pendiente = citasActivasDe(tel).find((c) => c.estado === 'pendiente_pago');
      for (const c of citasActivasDe(tel)) await sincronizarEvento(c);

      const r = { guardado: Object.keys(cambios), problemas, faltan };
      if (!faltan.length && !problemas.length) {
        if (pendiente) {
          r.siguiente_paso = `Datos completos. Manda ahora el link de pago del abono de ${plata(pendiente.abono)}: ${negocio.pago.linkMercadoPago}${negocio.pago.transferencia ? ' (o transferencia: ' + negocio.pago.transferencia + ')' : ''}. Pide que envíe foto o PDF del comprobante por aquí para dejar la hora confirmada.`;
        } else {
          const confirmadaSinAviso = citasActivasDe(tel).find((c) => c.estado === 'confirmada' && !c.confirmacion_enviada);
          if (confirmadaSinAviso && !turno.confirmacionEnviada) {
            await enviarConfirmacion(confirmadaSinAviso);
            turno.confirmacionEnviada = true;
            r.siguiente_paso = 'Resumen de la cita ya enviado al paciente. No lo repitas.';
          }
        }
      }
      return r;
    }

    case 'registrar_comprobante': {
      if (!turno.tieneAdjunto) {
        return { error: 'No llegó ninguna foto ni PDF en este mensaje. Pide que envíe la foto o el PDF del comprobante.' };
      }
      let cita = citaDelPaciente(tel, input.cita_id);
      if (cita.estado !== 'pendiente_pago') return { error: `La cita #${cita.id} no está pendiente de pago (estado: ${cita.estado}).` };
      const faltan = datosFaltantes(getContacto(tel));
      if (faltan.length) return { error: `Antes de confirmar faltan datos: ${faltan.join(', ')}. Pídelos.` };
      const montoOk = input.monto_visto >= cita.abono;
      cita = updateCita(cita.id, {
        estado: 'confirmada',
        comprobante: `${plata(input.monto_visto || 0)} · ${input.detalle}`.slice(0, 500),
      });
      await sincronizarEvento(cita);
      await enviarConfirmacion(cita);
      turno.confirmacionEnviada = true;
      const contacto = getContacto(tel);
      await avisarAdmin(
        `💰 Nueva hora pagada (por verificar en Mercado Pago)\n` +
          `${contacto.nombre_completo} · +${tel}\n` +
          `${negocio.tiposCita[cita.tipo].nombre} · ${etiquetaFechaHora(cita.inicio)}\n` +
          `Comprobante: ${cita.comprobante}${montoOk ? '' : `\n⚠️ El monto leído no alcanza el abono de ${plata(cita.abono)}`}\n` +
          `Si no llegó la plata, responde: nopago ${tel}`
      );
      return {
        resultado:
          'Hora confirmada y resumen enviado al paciente. No repitas fecha ni dirección; solo cierra con algo breve y cálido.' +
          (montoOk ? '' : ' Ojo: el monto leído parece menor al abono; menciónalo con tacto y di que el doctor lo revisará.'),
      };
    }

    case 'confirmar_asistencia': {
      const cita = citaDelPaciente(tel, input.cita_id);
      if (!['confirmada', 'asistencia_confirmada'].includes(cita.estado)) return { error: `La cita está en estado ${cita.estado}.` };
      const nueva = updateCita(cita.id, { estado: 'asistencia_confirmada' });
      await sincronizarEvento(nueva);
      return { resultado: `Asistencia confirmada para ${etiquetaFechaHora(cita.inicio)}. Agradece breve.` };
    }

    case 'reagendar_hora': {
      let cita = citaDelPaciente(tel, input.cita_id);
      const t = tipoCfg(cita.tipo);
      const inicio = DateTime.fromISO(input.nuevo_inicio, { setZone: true }).setZone(ZONA);
      if (!inicio.isValid) return { error: 'Fecha inválida.' };
      const fuera = dentroDeHorario(inicio.toISO(), t.duracionMin);
      if (fuera) return { error: fuera };
      const fin = inicio.plus({ minutes: t.duracionMin });
      if (!(await horaLibre(inicio.toISO(), fin.toISO()))) return { error: 'Esa hora no está libre. Busca otras.' };
      const anterior = etiquetaFechaHora(cita.inicio);
      const estado = cita.estado === 'asistencia_confirmada' ? 'confirmada' : cita.estado;
      cita = updateCita(cita.id, { inicio: inicio.toISO(), fin: fin.toISO(), estado, recordatorio_enviado: 0 });
      await actualizarEvento(cita.event_id, { inicio: cita.inicio, fin: cita.fin });
      await sincronizarEvento(cita);
      await avisarAdmin(`🔁 Reagendó: ${getContacto(tel).nombre_completo || '+' + tel}\nDe ${anterior}\nA ${etiquetaFechaHora(cita.inicio)}`);
      return { resultado: `Cita movida a ${etiquetaFechaHora(cita.inicio)}. El abono se mantiene. Confírmaselo en una línea.` };
    }

    case 'cancelar_hora': {
      const cita = citaDelPaciente(tel, input.cita_id);
      updateCita(cita.id, { estado: 'cancelada' });
      await borrarEvento(cita.event_id);
      updateContacto(tel, { estado: 'conversando' });
      await avisarAdmin(
        `❌ Canceló: ${getContacto(tel).nombre_completo || '+' + tel} · ${etiquetaFechaHora(cita.inicio)}` +
          (input.motivo ? `\nMotivo: ${input.motivo}` : '') +
          (cita.estado === 'confirmada' && cita.abono ? `\nTenía abono pagado (${plata(cita.abono)}).` : '')
      );
      return { resultado: 'Cita cancelada y hora liberada. Si había abono pagado, di que el doctor lo revisa. Deja la puerta abierta para reagendar.' };
    }

    case 'actualizar_lead': {
      const c = getContacto(tel);
      const juntar = (viejo, nuevo) => (nuevo ? (viejo && !viejo.includes(nuevo) ? `${viejo}; ${nuevo}` : nuevo) : undefined);
      updateContacto(tel, {
        motivo: input.motivo || undefined,
        sintomas: juntar(c.sintomas, input.sintomas),
        calificacion: input.calificacion || undefined,
        notas: juntar(c.notas, input.notas),
        estado: input.no_interesado ? 'perdido' : c.estado === 'nuevo' ? 'conversando' : undefined,
      });
      if (input.calificacion === 'caliente' && c.calificacion !== 'caliente') {
        await avisarAdmin(`🔥 Lead caliente: ${c.nombre_whatsapp || ''} +${tel}\nMotivo: ${input.motivo || c.motivo || '-'}`);
      }
      return { ok: true };
    }

    case 'derivar_a_humano': {
      updateContacto(tel, { bot_activo: 0 });
      const c = getContacto(tel);
      await avisarAdmin(
        `${input.urgente ? '🚨 URGENTE' : '🙋 Te necesitan'}: ${c.nombre_completo || c.nombre_whatsapp || ''} +${tel}\n` +
          `Motivo: ${input.motivo}\n` +
          `El bot quedó en pausa para este chat. Para reactivarlo: activa ${tel}`
      );
      turno.derivado = true;
      return {
        resultado:
          'Listo, el doctor fue avisado y el bot no responderá más en este chat. Dile al paciente en una línea que el Dr. Adolfo le escribe a la brevedad' +
          (input.urgente ? ' y, si es grave (hinchazón grande, fiebre, dificultad para tragar o respirar), que vaya a un servicio de urgencia.' : '.'),
      };
    }

    default:
      return { error: `Herramienta desconocida: ${nombre}` };
  }
}
