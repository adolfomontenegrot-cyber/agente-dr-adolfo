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
  // Pin de ubicación que se manda con cada hora confirmada (para que no pregunten dónde queda)
  ubicacion: { lat: -33.0161055, lng: -71.5511363, nombre: 'Dr. Adolfo Montenegro · Clínica Albar', direccion: '7 Norte 645, oficina 906, Viña del Mar' },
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
  horasAvisoMismoDia: 2,    // horas para hoy, solo con 2 h de aviso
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
  // Tres toques dentro de las 24 h (la ventana en que Instagram y WhatsApp dejan escribir gratis):
  // a la hora, a las 3 h y a las 23 h. Si la ventana se cierra de noche, el último se adelanta
  // a la última hora en que se puede escribir. Fuera de la ventana, WhatsApp usa la plantilla "seguimiento".
  seguimientos: [
    { trasHoras: 1, texto: 'Hola, ¿cómo estás? ¿Pudiste ver mi mensaje? Si quieres te busco una hora para tu primera consulta 🙂' },
    { trasHoras: 3, texto: 'Te escribo por tu primera consulta con el Dr. Adolfo. Dime qué día te acomoda y te busco una hora.' },
    { trasHoras: 23, texto: 'Te escribo por última vez para no insistirte 🙂 Si quieres venir a tu primera consulta, dime y te busco una hora.' },
  ],
  seguimientosSinRespuesta: 3,
  // Respuestas automáticas que manda Meta desde tu cuenta (la del anuncio, preguntas frecuentes...).
  // No las escribe el Dr. en persona, así que Mariana NO se pausa por ellas. Basta un pedazo del texto.
  respuestasAutomaticas: ['Soy el Dr. Adolfo, periodoncista (c)', 'Para prepararte bien la hora, cuéntame'], // también a quien todavía no contó qué le pasa
  horaPreferidaSeguimiento: { desde: 9, hasta: 21 }, // no inicia mensajes de noche

  // ----------------------------------------------------- Recordatorios de cita
  // Se mandan en orden; si la hora se agendó con poca anticipación, se salta a la que corresponda.
  // Una vez que confirma, ya no se le pide confirmar de nuevo: solo le llega el "te esperamos hoy".
  recordatorios: [
    { clave: '2d', horasAntes: 48 },
    { clave: '1d', horasAntes: 24 },
    { clave: 'hoy', mananaDelDia: true, desde: 8 }, // la mañana del día (si faltan al menos 1,5 h)
  ],
  recordatorioHorasAntes: 48, // (compatibilidad) el primero de la lista
  // Si a pocas horas sigue sin confirmar: 'avisar' te avisa a ti; 'liberar' además cancela la hora
  // en la agenda (queda libre para otro) y le escribe al paciente para reagendar.
  sinConfirmar: { horasAntes: 3, accion: 'avisar' },
};
