// Configuración técnica: todo sale de variables de entorno (archivo .env o Railway → Variables).
// Lo del negocio (precios, horarios, dirección, reglas) está en src/negocio.js.

function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name} (revisa .env.example)`);
  return v;
}

function opt(name, def) {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}

export const config = {
  port: Number(opt('PORT', 3000)),
  dataDir: opt('DATA_DIR', './data'),

  // Claude
  anthropicApiKey: () => req('ANTHROPIC_API_KEY'),
  model: opt('CLAUDE_MODEL', 'claude-sonnet-5-5'),

  // WhatsApp: 'meta' (Cloud API directa), 'dualhook' o '360dialog'
  waProvider: opt('WHATSAPP_PROVIDER', 'meta').toLowerCase(),
  d360ApiKey: () => req('D360_API_KEY'),
  d360Base: opt('D360_BASE_URL', 'https://waba-v2.360dialog.io'),
  // Meta directo o Dualhook: token (con Dualhook es la clave dh_live_…) e ID del número
  waToken: () => req('WHATSAPP_TOKEN'),
  waPhoneNumberId: () => req('WHATSAPP_PHONE_NUMBER_ID'),
  waVerifyToken: () => req('WHATSAPP_VERIFY_TOKEN'), // con 360dialog se usa como clave secreta del webhook
  waAppSecret: opt('WHATSAPP_APP_SECRET', ''), // si está, se valida la firma de cada webhook
  graphVersion: opt('GRAPH_API_VERSION', 'v23.0'),
  templateLang: opt('WHATSAPP_TEMPLATE_LANG', 'es'),
  // Plantillas aprobadas en Meta (para escribir fuera de la ventana de 24 h). Vacío = no se usa.
  tplRecordatorio: opt('TEMPLATE_RECORDATORIO', 'recordatorio_cita'),
  tplConfirmacion: opt('TEMPLATE_CONFIRMACION', 'confirmacion_cita'),
  tplSeguimiento: opt('TEMPLATE_SEGUIMIENTO', 'seguimiento'),
  tplAvisoAdmin: opt('TEMPLATE_AVISO_ADMIN', 'aviso_interno'),

  // Adolfo (admin): recibe avisos y puede mandar comandos al bot
  adminPhones: opt('ADMIN_PHONES', '')
    .split(',')
    .map((s) => s.replace(/\D/g, ''))
    .filter(Boolean),

  // Google Calendar (cuenta de servicio)
  googleClientEmail: () => req('GOOGLE_CLIENT_EMAIL'),
  googlePrivateKey: () => req('GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n'),
  calendarId: () => req('GOOGLE_CALENDAR_ID'),

  // Agenda de la web Albar (Railway). Si ALBAR_WEB_URL está, el bot agenda en la web en vez de Google Calendar.
  albarWebUrl: opt('ALBAR_WEB_URL', '').replace(/\/$/, ''),
  botApiSecret: () => req('BOT_API_SECRET'),
  get modoWeb() {
    return Boolean(this.albarWebUrl);
  },
  minutosParaPagar: Number(opt('MINUTOS_PARA_PAGAR', 60)), // cuánto guarda la web la hora mientras el paciente paga

  // Tratamientos del catálogo de Albar que usa este agente (ids exactos de la web)
  tratamientoPrimeraConsulta: opt('TRATAMIENTO_PRIMERA_CONSULTA', 'primera-consulta'),
  tratamientoSesion: opt('TRATAMIENTO_SESION', 'sesion-tratamiento'), // interno, sin cobro online
  profesionalId: opt('ALBAR_PROFESIONAL_ID', 'any'), // id del Dr. Adolfo en la web
  correoRespaldo: opt('CORREO_RESPALDO', ''), // si un paciente no tiene correo, la reserva usa este

  // Plantillas de las órdenes del Dr. Adolfo (nombres exactos aprobados en Meta)
  tplOrdenAgenda: opt('TEMPLATE_ORDEN_AGENDA', 'orden_agenda'),
  tplRecaptura: opt('TEMPLATE_RECAPTURA', 'recaptura_v2'),
  tplRecapturaPerio: opt('TEMPLATE_RECAPTURA_PERIO', 'recaptura_perio'),
  tplRecapturaAntigua: opt('TEMPLATE_RECAPTURA_ANTIGUA', 'recaptura'), // respaldo mientras Meta aprueba las nuevas
  tplControl: opt('TEMPLATE_CONTROL', 'control'),
  tplPrimera: opt('TEMPLATE_PRIMERA', 'primera_consulta'),

  // Nombre con que se presenta la asistente virtual (siempre aclara que es virtual)
  nombreAsistente: opt('ASISTENTE_NOMBRE', 'Mariana'),


  // Modo prueba: no llama a Meta ni a Google, imprime en consola (para probar local)
  dryRun: opt('DRY_RUN', 'false') === 'true',
};
