// ============================================================================
//  TODO LO DE LA CLÍNICA SE EDITA AQUÍ
//  Precios, horarios, dirección, reglas de venta y textos fijos.
//  Después de cambiar algo, vuelve a desplegar (en Railway basta con subir el cambio).
// ============================================================================

export const negocio = {
  clinica: 'consulta del Dr. Adolfo Montenegro (Clínica Albar)',
  profesional: 'Dr. Adolfo Montenegro',
  credencial: 'Periodoncista (c)', // nunca "especialista"
  nombreAgente: 'asistente virtual del Dr. Adolfo', // así se presenta siempre (con su nombre, ver ASISTENTE_NOMBRE)
  direccion: '7 Norte 645, oficina 906, Viña del Mar',
  comoLlegar: 'Clínica Albar. Mapa: https://share.google/PHtJMLacq6jVXa2pS',
  whatsapp: '+56 9 8742 3993',
  instagram: '@dradolfomontenegro',
  zonaHoraria: 'America/Santiago',

  // ---------------------------------------------------------------- Horarios
  // Bloques en que el bot puede ofrecer horas (formato 24 h). Día: 1 = lunes … 7 = domingo.
  // Lo que ya esté ocupado en Google Calendar se descuenta solo.
  horario: {
    1: [['10:00', '13:00'], ['14:30', '19:00']],
    2: [['10:00', '13:00'], ['14:30', '19:00']],
    3: [['10:00', '13:00'], ['14:30', '19:00']],
    4: [['10:00', '13:00'], ['14:30', '19:00']],
    5: [['10:00', '13:00'], ['14:30', '18:00']],
    6: [],
    7: [],
  },
  // Días bloqueados (feriados, vacaciones). Formato AAAA-MM-DD.
  diasBloqueados: ['2026-12-08', '2026-12-25', '2027-01-01'],
  minutosEntreCitas: 0,      // colchón entre una cita y otra
  diasMinimoAnticipacion: 1, // 1 = nunca horas para hoy, mínimo mañana
  diasHorizonte: 14,         // hasta cuántos días adelante ofrece horas
  maxDiasAOfrecer: 3,        // en cada respuesta ofrece hasta 3 días…
  maxHorasPorDia: 3,         // …con hasta 3 horas por día (un día por línea)

  // ------------------------------------------------- Tipos de cita que agenda
  // abono: monto que se paga antes para dejar la hora confirmada (0 = no pide pago previo).
  tiposCita: {
    evaluacion: {
      nombre: 'Evaluación',
      duracionMin: 45,
      precio: 10000,
      abono: 10000,
      detalle:
        'Diagnóstico completo diente por diente: revisión de encías, caries y lo que necesites. Al final te explico el plan y los valores.',
      llevar: 'Si tienes radiografías recientes, tráelas.',
    },
    higiene: {
      nombre: 'Limpieza (higiene)',
      duracionMin: 60,
      precio: 35000,
      abono: 10000, // ⚠️ confirmar: ¿se pide abono en la higiene? (se descuenta del total)
      detalle:
        'Sesión de 1 hora: revisión, destartraje (sacar el sarro), profilaxis e instrucción de higiene personalizada. Incluye cepillo Vitis Encías, cepillos interproximales, orden de radiografías y un control.',
      llevar: 'Trae tus cepillos de dientes para revisar tu técnica.',
    },
  },

  // ------------------------------------------------------------------- Pagos
  pago: {
    linkMercadoPago: 'https://mpago.la/1vNMjNM', // link del abono de $10.000
    transferencia: '', // ⚠️ opcional: pega aquí los datos de transferencia si quieres ofrecerlos
    horasParaPagar: 12, // si no llega el comprobante en este plazo, la hora se libera
  },

  // --------------------------------------------------------- Lo que sí sabe
  // Información que el bot puede usar para responder. Escríbelo como se lo dirías a una secretaria.
  conocimiento: `
- Valores que SÍ se dan por mensaje (solo estos):
  • Evaluación: $10.000. Se paga al reservar. Incluye diagnóstico diente por diente.
  • Limpieza / higiene: $35.000 (1 hora).
  • Plan Encías Sanas 365: acompañamiento anual de encías con limpiezas, controles cada 2-3 meses, radiografías, cepillos y técnica de higiene. El valor se conversa en la evaluación.
- Cualquier otro tratamiento (periodoncia, prótesis, coronas, incrustaciones, endodoncia, extracciones, blanqueamiento, estética) NO se cotiza por mensaje: primero hay que hacer la evaluación, porque el valor depende de cada caso.
- Radiografías: periapical $5.000, panorámica $15.000 (si se necesitan, se indican en la evaluación).
- Tener ortodoncia (frenillos) NO encarece el tratamiento.
- En la clínica trabaja un equipo: el Dr. Adolfo ve encías, limpiezas, prótesis, restauraciones e incrustaciones; colegas de la red hacen endodoncia, coronas y extracciones en la misma consulta.
- Atención particular, sin bonos Fonasa. (⚠️ confirmar; si preguntan por isapre o seguros y no sabes, deriva a humano)
- No se atiende el mismo día; la primera hora disponible es desde mañana.
- Urgencias (dolor fuerte, hinchazón de la cara, fiebre, sangrado que no para, golpe en un diente): derivar a humano y recomendar ir a un servicio de urgencia si es grave.
`.trim(),

  // Lo mismo, pero para cuando el bot agenda en la web (los precios vienen del catálogo de la web).
  conocimientoWeb: `
- Plan Encías Sanas 365: acompañamiento anual de encías con limpiezas, controles cada 2-3 meses, radiografías, cepillos y técnica de higiene. El valor se conversa en la evaluación.
- Radiografías: periapical $5.000, panorámica $15.000 (si se necesitan, se indican en la evaluación).
- Tener ortodoncia (frenillos) NO encarece el tratamiento.
- En la clínica trabaja un equipo: odontología (Dr. Adolfo Montenegro y colegas) y estética facial / armonización orofacial.
- Hay reembolso con seguros complementarios (BCI Seguros, BICE Vida, Vida Security, Sura, Zurich). No hay bonos Fonasa.
- Urgencias (dolor fuerte, hinchazón de la cara, fiebre, sangrado que no para, golpe en un diente): derivar a humano y recomendar ir a un servicio de urgencia si es grave.
`.trim(),

  // ------------------------------------------------ Seguimiento de leads mudos
  // Si un lead deja de responder SIN haber agendado. Nunca insiste sobre un "no".
  // Si contó qué le pasa: hasta 4 toques (1 h, 24 h, 3 días y 7 días). Si nunca contestó: solo los 2 primeros.
  seguimientos: [
    { trasHoras: 1, texto: '¿Pudiste ver los horarios? Si te acomoda otro día, dime y te busco algo.' },
    { trasHoras: 24, texto: 'Hola, ¿cómo estás? Te escribo por tu consulta con el Dr. Adolfo. ¿Te ayudo a dejar tu hora?' },
    { trasHoras: 72, texto: 'Si quieres venir esta semana a la primera consulta, te busco una hora 🦷' },
    { trasHoras: 168, texto: 'Cualquier cosa, acá estoy.' },
  ],
  seguimientosSinRespuesta: 2, // si nunca contó qué le pasa, solo estos primeros toques
  horaPreferidaSeguimiento: { desde: 9, hasta: 21 }, // no inicia mensajes de noche

  // ----------------------------------------------------- Recordatorio de cita
  recordatorioHorasAntes: 24,
};
