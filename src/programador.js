// Tareas automáticas cada 5 minutos: recordatorios 24 h antes, horas sin pago y seguimiento de leads.
import { DateTime } from 'luxon';
import { config } from './config.js';
import { esInstagram, renovarToken } from './instagram.js';
import { negocio } from './negocio.js';
import { getDb, getContacto, updateCita, updateContacto, citasActivas, citasActivasDe, listContactos, getPaciente, ordenesAbiertasDe } from './db.js';
import { borrarEvento, etiquetaFechaHora } from './calendar.js';
import { ventanaAbierta } from './whatsapp.js';
import { enviar, enviarConBotones, enviarPlantillaRegistrada, avisarAdmin } from './salida.js';
import { crearCita, getCitaPorWebId } from './db.js';
import * as web from './web.js';
import { enviarConfirmacionWeb } from './herramientas-web.js';
import { plata } from './util.js';
import { sincronizarPacientes } from './pacientes.js';
import { puedeHablarCon, motivoBloqueo } from './control.js';
import { getAjuste, setAjuste } from './db.js';
import { redactarSeguimiento } from './agente.js';

const ZONA = negocio.zonaHoraria;
const horaDeEscribir = (a, desde = 9, hasta = 21) => a.hour >= desde && a.hour < hasta;
const primerNombre = (c) => (c.nombre_completo || c.nombre_whatsapp || '').split(' ')[0];

// ----------------------------------------------------- Recordatorios de cita
// 2 días antes, 1 día antes y la mañana del día (negocio.recordatorios). Mientras no confirme, cada uno
// le pide confirmar con botones; cuando confirma, solo le llega el "te esperamos hoy".
const enviados = (cita) => new Set(String(cita.recordatorios || '').split(',').filter(Boolean));
const marcar = (cita, claves) =>
  updateCita(cita.id, { recordatorios: [...new Set([...enviados(cita), ...claves])].join(','), recordatorio_enviado: 1 });

/** Qué recordatorio le toca ahora a esta cita (o null). Si hay varios atrasados, solo el más cercano a la hora. */
export function recordatorioQueToca(cita, ahora) {
  const inicio = DateTime.fromISO(cita.inicio).setZone(ZONA);
  const horasFaltan = inicio.diff(ahora, 'hours').hours;
  if (horasFaltan < 1.5) return null; // 1,5 h: así las citas de las 10:00 alcanzan el recordatorio de las 8:00
  const ya = enviados(cita);
  // Recién agendada: ya recibió su confirmación, no se le recuerda al tiro
  const creada = cita.creado ? DateTime.fromSQL(cita.creado, { zone: 'utc' }) : null;
  const reciente = creada?.isValid && ahora.diff(creada, 'hours').hours < 12;
  const pasos = negocio.recordatorios || [{ clave: '1d', horasAntes: negocio.recordatorioHorasAntes || 24 }];
  const vencidos = pasos.filter((p) => {
    if (ya.has(p.clave)) return false;
    if (p.mananaDelDia) return inicio.hasSame(ahora, 'day') && ahora.hour >= (p.desde ?? 8);
    return horasFaltan <= p.horasAntes && ahora.hour >= 9;
  });
  if (!vencidos.length) return null;
  const toca = vencidos.at(-1);
  if (reciente && !toca.mananaDelDia) return { paso: null, saltar: vencidos.map((p) => p.clave) };
  return { paso: toca, saltar: vencidos.map((p) => p.clave) };
}

export async function recordatorios(ahora = DateTime.now().setZone(ZONA)) {
  if (!horaDeEscribir(ahora, 8, 21)) return;
  for (const cita of citasActivas()) {
    if (!['confirmada', 'asistencia_confirmada'].includes(cita.estado)) continue;
    if (!puedeHablarCon(cita.telefono)) continue; // pausa general o modo prueba: se manda cuando se levante
    const t = recordatorioQueToca(cita, ahora);
    if (!t) continue;
    if (!t.paso) {
      marcar(cita, t.saltar);
      continue;
    }
    const confirmo = cita.estado === 'asistencia_confirmada';
    const c = getContacto(cita.telefono);
    const nombre = primerNombre(c);
    const tipo = (negocio.tiposCita[cita.tipo]?.nombre || cita.tipo || 'cita').toLowerCase();
    const cuando = etiquetaFechaHora(cita.inicio);
    const hora = DateTime.fromISO(cita.inicio).setZone(ZONA).toFormat('HH:mm');
    const hoy = t.paso.mananaDelDia;
    try {
      if (confirmo) {
        // Ya confirmó: no se le vuelve a preguntar. Solo el día mismo, y solo si se le puede escribir gratis.
        if (hoy && ventanaAbierta(c.ultimo_entrante)) {
          await enviar(cita.telefono, `Hola${nombre ? ' ' + nombre : ''}, ¿cómo estás? Te esperamos hoy a las ${hora} 😊\n📍 ${negocio.direccion}`);
        }
      } else if (ventanaAbierta(c.ultimo_entrante)) {
        const texto = hoy
          ? `Hola${nombre ? ' ' + nombre : ''}, ¿cómo estás? Hoy tienes tu ${tipo} a las ${hora} con el Dr. Adolfo.\n📍 ${negocio.direccion}\n¿Nos confirmas que vienes?`
          : `Hola${nombre ? ' ' + nombre : ''}, ¿cómo estás? Soy ${config.nombreAsistente}, la asistente virtual del Dr. Adolfo Montenegro.\nTe recuerdo tu ${tipo}: ${cuando}.\n📍 ${negocio.direccion}\n¿Nos confirmas tu asistencia?`;
        await enviarConBotones(cita.telefono, texto, [
          { id: `conf_${cita.id}`, titulo: 'Confirmo' },
          { id: `reag_${cita.id}`, titulo: 'Necesito reagendar' },
        ]);
      } else if (config.tplRecordatorio) {
        await enviarPlantillaRegistrada(
          cita.telefono,
          config.tplRecordatorio,
          [nombre || 'hola', tipo, cuando],
          `[Recordatorio por plantilla] ${tipo} ${cuando} — botones: Confirmo / Necesito reagendar`
        );
      } else {
        console.warn('Sin plantilla de recordatorio y ventana cerrada para', cita.telefono);
      }
      marcar(cita, t.saltar);
    } catch (e) {
      console.error('Recordatorio falló', cita.id, e.message);
      if (String(e.message).includes('template')) marcar(cita, t.saltar);
    }
  }
}

/** A pocas horas de la cita y sin confirmar: te avisa a ti, o libera la hora si así lo configuraste. */
export async function sinConfirmar(ahora = DateTime.now().setZone(ZONA)) {
  const regla = negocio.sinConfirmar;
  if (!regla) return;
  for (const cita of citasActivas()) {
    if (cita.estado !== 'confirmada') continue;
    const ya = enviados(cita);
    if (ya.has('sin_conf') || !['2d', '1d', 'hoy'].some((k) => ya.has(k))) continue; // solo si alcanzó a recibir recordatorios
    const horasFaltan = DateTime.fromISO(cita.inicio).diff(ahora, 'hours').hours;
    if (horasFaltan > regla.horasAntes || horasFaltan < 0) continue;
    const c = getContacto(cita.telefono);
    const quien = c.nombre_completo || c.nombre_whatsapp || '';
    const cuando = etiquetaFechaHora(cita.inicio);
    marcar(cita, ['sin_conf']);
    if (regla.accion === 'liberar' && cita.web_id && puedeHablarCon(cita.telefono)) {
      try {
        await web.cancelar(cita.web_id);
        updateCita(cita.id, { estado: 'liberada' });
        await enviar(
          cita.telefono,
          `Hola${primerNombre(c) ? ' ' + primerNombre(c) : ''}, ¿cómo estás? Como no alcanzamos a confirmar tu hora de ${cuando}, la liberamos 🙏\nSi quieres, te busco otra.`
        ).catch((e) => console.error('Aviso de hora liberada', e.message));
        await avisarAdmin(`🔓 Liberé la hora de ${quien} +${cita.telefono} (${cuando}) porque no confirmó. Quedó libre en la agenda.`);
        continue;
      } catch (e) {
        console.error('No pude liberar la cita', cita.id, e.message);
      }
    }
    await avisarAdmin(
      `⚠️ ${quien} +${cita.telefono} no ha confirmado su hora de ${cuando} (cita #${cita.id}).\n` +
        `Si quieres dejarla libre para otro paciente, escribe: libera ${cita.id}`
    );
  }
}

// ------------------------------------------------- Horas con pago pendiente
export async function pagosPendientes(ahora = DateTime.now().setZone(ZONA)) {
  for (const cita of citasActivas()) {
    if (cita.estado !== 'pendiente_pago') continue;
    const creada = DateTime.fromSQL(cita.creado, { zone: 'utc' });
    const inicio = DateTime.fromISO(cita.inicio);
    const plazo = DateTime.min(creada.plus({ hours: negocio.pago.horasParaPagar }), inicio.minus({ hours: 2 }));
    const c = getContacto(cita.telefono);

    if (ahora >= plazo) {
      updateCita(cita.id, { estado: 'liberada' });
      await borrarEvento(cita.event_id);
      updateContacto(cita.telefono, { estado: 'conversando' });
      if (ventanaAbierta(c.ultimo_entrante) && c.bot_activo) {
        await enviar(
          cita.telefono,
          `Hola, como no alcancé a recibir el comprobante, liberé la hora del ${etiquetaFechaHora(cita.inicio)}.\nSi quieres la buscamos de nuevo, me dices 😊`
        ).catch((e) => console.error(e.message));
      }
      await avisarAdmin(`🕓 Hora liberada por falta de pago: ${c.nombre_completo || c.nombre_whatsapp || ''} +${cita.telefono} · ${etiquetaFechaHora(cita.inicio)}`);
      continue;
    }

    // Recordatorio de pago a mitad de plazo
    const mitad = creada.plus({ milliseconds: plazo.diff(creada).milliseconds / 2 });
    if (!cita.aviso_pago_enviado && ahora >= mitad && horaDeEscribir(ahora) && c.bot_activo && ventanaAbierta(c.ultimo_entrante)) {
      await enviar(
        cita.telefono,
        `Hola, ¿cómo estás? Te estoy guardando la hora del ${etiquetaFechaHora(cita.inicio)} 🙌\nCuando hagas el abono, mándame la foto del comprobante y queda confirmada.\n${negocio.pago.linkMercadoPago}`
      ).catch((e) => console.error(e.message));
      updateCita(cita.id, { aviso_pago_enviado: 1 });
    }
  }
}

// ------------------------------------------------ Seguimiento de leads mudos
export async function seguimientos(ahora = DateTime.now().setZone(ZONA)) {
  const { desde, hasta } = negocio.horaPreferidaSeguimiento;
  if (!horaDeEscribir(ahora, desde, hasta)) return;
  for (const c of listContactos()) {
    if (config.adminPhones.includes(c.telefono) || c.telefono.startsWith('admin:')) continue;
    if (getPaciente(c.telefono) || ordenesAbiertasDe(c.telefono).length) continue; // pacientes y órdenes no son leads
    if (!puedeHablarCon(c.telefono)) continue;
    if (!c.bot_activo || (c.pausado_hasta && new Date(c.pausado_hasta) > new Date(ahora.toISO()))) continue; // el Dr. está hablando con él
    if (!['nuevo', 'conversando'].includes(c.estado)) continue;
    if (!c.ultimo_entrante || !c.ultimo_saliente) continue;
    if (new Date(c.ultimo_saliente) < new Date(c.ultimo_entrante)) continue; // la pelota está del lado del bot, no del paciente
    if (citasActivasDe(c.telefono).length) continue;
    const tope = c.motivo ? negocio.seguimientos.length : negocio.seguimientosSinRespuesta || negocio.seguimientos.length;
    if (c.seguimientos_enviados >= tope) continue;
    const paso = negocio.seguimientos[c.seguimientos_enviados];
    if (!paso) continue;
    const anterior = negocio.seguimientos[c.seguimientos_enviados - 1];
    const entrante = DateTime.fromISO(c.ultimo_entrante);
    const horas = ahora.diff(entrante, 'hours').hours;
    const igSinWa = esInstagram(c.telefono) && !c.wa; // Instagram sin WhatsApp: solo se le puede escribir dentro de 24 h
    if (igSinWa && (horas >= 23.5 || paso.trasHoras >= 24)) {
      updateContacto(c.telefono, { seguimientos_enviados: tope, estado: 'perdido' });
      continue;
    }

    let toca = horas >= paso.trasHoras;
    // Si la ventana de 24 h se cierra de noche, este toque se adelanta a la última hora en que se puede escribir
    if (!toca && paso.trasHoras < 24 && horas >= Math.max(anterior?.trasHoras ?? 0, paso.trasHoras / 2)) {
      const cierre = entrante.plus({ hours: 23.5 });
      const finHoy = ahora.set({ hour: hasta, minute: 0, second: 0, millisecond: 0 });
      const mananaTemprano = ahora.plus({ days: 1 }).set({ hour: desde, minute: 0, second: 0, millisecond: 0 });
      if (cierre > finHoy && cierre <= mananaTemprano && ahora >= finHoy.minus({ hours: 1 })) toca = true;
    }
    if (!toca) continue;
    // Si se juntaron (por la noche o porque Mariana estuvo en pausa), no salen uno tras otro
    if (anterior && ahora.diff(DateTime.fromISO(c.ultimo_saliente), 'hours').hours < Math.min(paso.trasHoras - anterior.trasHoras, 2)) continue;

    const ultimo = c.seguimientos_enviados === tope - 1;
    try {
      if (igSinWa || ventanaAbierta(c.ultimo_entrante, new Date(ahora.toISO()))) {
        await enviar(c.telefono, await redactarSeguimiento(c.telefono, paso.texto, { ultimo }));
      } else if (config.tplSeguimiento) {
        await enviarPlantillaRegistrada(c.telefono, config.tplSeguimiento, [primerNombre(c) || 'hola'], `[Seguimiento por plantilla] ${paso.texto}`);
      }
    } catch (e) {
      console.error('Seguimiento falló', c.telefono, e.message);
    }
    updateContacto(c.telefono, {
      seguimientos_enviados: c.seguimientos_enviados + 1,
      estado: ultimo ? 'perdido' : undefined,
    });
  }
}

// --------------------------------------------- Modo web: sincronizar con la web
/** Reservas que esperan pago: ¿ya pagaron en la web? ¿se venció la hora? */
export async function pagosWeb(ahora = DateTime.now().setZone(ZONA)) {
  for (const cita of citasActivas()) {
    if (!cita.web_id || cita.estado !== 'pendiente_pago') continue;
    let b;
    try {
      b = await web.verReserva(cita.web_id);
    } catch (e) {
      console.error('No pude revisar la reserva', cita.web_id, e.message);
      continue;
    }
    const c = getContacto(cita.telefono);
    const estado = web.estadoLocal(b);

    if (estado === 'confirmada' || estado === 'asistencia_confirmada') {
      const n = updateCita(cita.id, { estado });
      if (!n.confirmacion_enviada) await enviarConfirmacionWeb(n).catch((e) => console.error(e.message));
      await avisarAdmin(
        `💰 Pagó online y quedó confirmada\n${c.nombre_completo || c.nombre_whatsapp || ''} · +${cita.telefono}\n` +
          `${cita.tipo}${cita.profesional ? ' con ' + cita.profesional : ''} · ${etiquetaFechaHora(cita.inicio)} · ${plata(cita.abono)}`
      );
      continue;
    }
    if (estado !== 'pendiente_pago') {
      updateCita(cita.id, { estado: estado === 'cancelada' ? 'cancelada' : 'liberada' });
      updateContacto(cita.telefono, { estado: 'conversando' });
      if (ventanaAbierta(c.ultimo_entrante) && c.bot_activo) {
        await enviar(
          cita.telefono,
          `Hola${primerNombre(c) ? ' ' + primerNombre(c) : ''}, ¿cómo estás? Como no alcanzó a llegar el pago, se liberó la hora del ${etiquetaFechaHora(cita.inicio)}.\nSi quieres te busco otra, me dices 😊`
        ).catch((e) => console.error(e.message));
      }
      await avisarAdmin(`🕓 Hora liberada por falta de pago: ${c.nombre_completo || c.nombre_whatsapp || ''} +${cita.telefono} · ${etiquetaFechaHora(cita.inicio)}`);
      continue;
    }
    // Sigue esperando: un recordatorio a la mitad del plazo
    const creada = DateTime.fromSQL(cita.creado, { zone: 'utc' });
    const vence = b.venceEn ? DateTime.fromISO(b.venceEn) : null;
    if (!vence || cita.aviso_pago_enviado || !cita.pay_url) continue;
    const mitad = creada.plus({ milliseconds: vence.diff(creada).milliseconds / 2 });
    if (ahora >= mitad && horaDeEscribir(ahora, 8, 22) && c.bot_activo && ventanaAbierta(c.ultimo_entrante)) {
      const quedan = Math.max(1, Math.round(vence.diff(ahora, 'minutes').minutes));
      await enviar(
        cita.telefono,
        `Hola${primerNombre(c) ? ' ' + primerNombre(c) : ''}, ¿cómo estás? Te sigo guardando la hora del ${etiquetaFechaHora(cita.inicio)} 🙌\n¿Te interesa mantenerla o la libero para otra persona?\nSi la quieres, te quedan ${quedan} min para pagar:\n${cita.pay_url}`
      ).catch((e) => console.error(e.message));
      updateCita(cita.id, { aviso_pago_enviado: 1 });
    }
  }
}

/** Trae las reservas de los próximos 7 días de la web (también las hechas en la web o el panel) para recordarlas por WhatsApp. */
export async function sincronizarAgendaWeb(ahora = DateTime.now().setZone(ZONA)) {
  const desde = ahora.toISODate();
  const hasta = ahora.plus({ days: 31 }).toISODate();
  const reservas = await web.agenda(desde, hasta);
  const primeraVez = !getAjuste('agenda_sincronizada');
  const vistas = new Set(reservas.map((b) => String(b.id)));
  for (const b of reservas) {
    // Solo las citas del Dr. Adolfo: los pacientes de otros profesionales de Albar no reciben mensajes desde su número
    if (config.profesionalId && config.profesionalId !== 'any' && b.profesionalId && b.profesionalId !== config.profesionalId) continue;
    const estado = web.estadoLocal(b);
    const inicio = web.isoDe(b.fecha, b.inicio);
    const fin = web.isoDe(b.fecha, b.fin);
    const existente = getCitaPorWebId(b.id);
    if (existente) {
      const cambios = { estado, profesional: b.profesional, tipo: b.tratamiento };
      if (existente.inicio !== inicio) Object.assign(cambios, { inicio, fin, recordatorio_enviado: 0 });
      // Las que esperan pago las maneja pagosWeb (para avisar al paciente)
      if (existente.estado === 'pendiente_pago') delete cambios.estado;
      updateCita(existente.id, cambios);
      continue;
    }
    if (estado !== 'confirmada' && estado !== 'asistencia_confirmada') continue;
    const tel = web.telefonoWa(b.telefono);
    if (tel.length < 11) continue;
    const c = getContacto(tel);
    // El nombre de la ficha de Albar manda sobre el apodo de Instagram ("Antisocial (IG)")
    if (b.nombre && (!c.nombre_completo || /\(IG\)/.test(c.nombre_completo))) updateContacto(tel, { nombre_completo: b.nombre });
    if (!c.correo && b.correo) updateContacto(tel, { correo: b.correo });
    // Cita agendada por fuera de Mariana (el Dr. desde el panel, o la web): queda pendiente de confirmación (2).
    // En la primera sincronización no se manda nada, para no escribirle a toda la agenda que ya existía.
    crearCita({
      telefono: tel, tipo: b.tratamiento, inicio, fin, estado, abono: b.abono,
      web_id: b.id, profesional: b.profesional, confirmacion_enviada: primeraVez ? 1 : 2,
    });
  }
  // Reservas que se borraron en Albar: la cita local se cancela, para no recordarla ni pedir confirmación de algo que ya no existe
  if (Array.isArray(reservas) && reservas.length) {
    for (const cita of citasActivas()) {
      if (!cita.web_id || vistas.has(String(cita.web_id)) || cita.estado === 'pendiente_pago') continue;
      const dia = DateTime.fromISO(cita.inicio).setZone(ZONA).toISODate();
      if (dia < desde || dia > hasta) continue;
      updateCita(cita.id, { estado: 'cancelada', confirmacion_enviada: 1 });
    }
  }
  if (primeraVez) setAjuste('agenda_sincronizada', new Date().toISOString());
}

// ------------------------------------------ Confirmación de citas agendadas por fuera
export const TEXTO_CONFIRMACION = (nombre, tipo, cuando) =>
  `Hola${nombre ? ' ' + nombre : ''}, ¿cómo estás? Soy ${config.nombreAsistente}, la asistente virtual del Dr. Adolfo Montenegro.\n` +
  `Tu ${tipo} quedó agendada para el ${cuando}.\n📍 ${negocio.direccion}\nSi necesitas cambiarla, respóndeme por aquí.`;

export async function confirmacionesExternas(ahora = DateTime.now().setZone(ZONA)) {
  if (!horaDeEscribir(ahora)) return; // de noche espera a la mañana
  for (const cita of citasActivas()) {
    if (cita.confirmacion_enviada !== 2) continue;
    const inicio = DateTime.fromISO(cita.inicio).setZone(ZONA);
    if (inicio < ahora) {
      updateCita(cita.id, { confirmacion_enviada: 1 });
      continue;
    }
    if (!puedeHablarCon(cita.telefono)) continue; // modo prueba o pausa: se manda cuando se levante
    // Dos citas a la misma hora para el mismo paciente: se confirma una sola vez
    const gemela = citasActivas().find((o) => o.id !== cita.id && o.telefono === cita.telefono && o.inicio === cita.inicio && o.confirmacion_enviada === 1);
    if (gemela) {
      updateCita(cita.id, { confirmacion_enviada: 1 });
      continue;
    }
    const c = getContacto(cita.telefono);
    const tipo = (negocio.tiposCita[cita.tipo]?.nombre || cita.tipo || 'hora').toLowerCase();
    const cuando = etiquetaFechaHora(cita.inicio);
    const nombre = primerNombre(c);
    const texto = TEXTO_CONFIRMACION(nombre, tipo, cuando);
    try {
      if (ventanaAbierta(c.ultimo_entrante)) {
        await enviar(cita.telefono, texto);
      } else if (config.tplConfirmacion) {
        await enviarPlantillaRegistrada(cita.telefono, config.tplConfirmacion, [nombre || 'hola', tipo, cuando], texto);
      } else {
        continue;
      }
      updateCita(cita.id, { confirmacion_enviada: 1 });
    } catch (e) {
      console.error('Confirmación de cita falló', cita.id, e.message);
      if (String(e.message).includes('template')) updateCita(cita.id, { confirmacion_enviada: 1 });
    }
  }
}

// ---------------------------------------------- Aviso si un paciente quedó sin respuesta
// Si el último mensaje de una conversación es del paciente y nadie (ni Mariana ni el Dr.) le contestó en 30 min,
// le avisa al Dr. Adolfo. Un aviso por mensaje; de noche espera a la mañana.
export async function avisosSinRespuesta(ahora = DateTime.now().setZone(ZONA)) {
  if (!horaDeEscribir(ahora, 8, 22)) return;
  const filas = getDb()
    .prepare(
      `SELECT m.telefono, m.id, m.texto FROM mensajes m
       JOIN (SELECT telefono, MAX(id) AS id FROM mensajes WHERE telefono NOT LIKE 'admin:%' GROUP BY telefono) u ON u.id = m.id
       WHERE m.rol = 'user' AND m.creado <= datetime('now', '-30 minutes') AND m.creado >= datetime('now', '-12 hours')`
    )
    .all();
  for (const f of filas) {
    if (config.adminPhones.includes(f.telefono)) continue;
    if (motivoBloqueo(f.telefono)) continue; // modo prueba o pausa: ya se avisó al llegar
    const clave = `aviso_silencio:${f.telefono}`;
    if (getAjuste(clave) === String(f.id)) continue;
    setAjuste(clave, String(f.id));
    const c = getContacto(f.telefono);
    const quien = c.nombre_completo || c.nombre_whatsapp || '';
    await avisarAdmin(
      `⏰ ${quien} +${f.telefono} lleva más de 30 min sin respuesta.\nSu último mensaje: "${f.texto.slice(0, 200)}"\nRespóndele desde la app de Mariana, o escribe "activa ${f.telefono}" si quieres que ella retome.`
    );
  }
}

let corriendo = false;
export function iniciarProgramador() {
  const tick = async () => {
    if (corriendo) return;
    corriendo = true;
    try {
      getDb();
      if (config.modoWeb) {
        await sincronizarPacientes({ siPasaron: 10 * 60_000 }).catch((e) => console.error('Sincronizar pacientes:', e.message));
        await pagosWeb();
        await sincronizarAgendaWeb().catch((e) => console.error('Sincronizar agenda web:', e.message));
        await confirmacionesExternas().catch((e) => console.error('Confirmaciones:', e.message));
      } else {
        await pagosPendientes();
      }
      await recordatorios();
      await sinConfirmar().catch((e) => console.error('Sin confirmar:', e.message));
      await seguimientos();
      await avisosSinRespuesta().catch((e) => console.error('Avisos sin respuesta:', e.message));
      await renovarToken().catch((e) => console.error('Instagram:', e.message));
    } catch (e) {
      console.error('Programador:', e);
    } finally {
      corriendo = false;
    }
  };
  setTimeout(tick, 15_000);
  // En modo web se revisa cada minuto, para confirmar los pagos al tiro
  return setInterval(tick, (config.modoWeb ? 1 : 5) * 60_000);
}
