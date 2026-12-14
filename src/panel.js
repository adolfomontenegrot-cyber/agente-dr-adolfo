// Página privada del Dr. Adolfo: cómo van las órdenes, invitar pacientes y cargar la lista de pacientes.
// Se entra con la clave PANEL_CLAVE (usuario: cualquiera). Sin clave configurada, la página no se abre.
import crypto from 'node:crypto';
import express from 'express';
import { DateTime } from 'luxon';
import { config } from './config.js';
import { negocio } from './negocio.js';
import { listPacientes, ordenesRecientes, getHistorial } from './db.js';
import { ESTADOS, importarCsv, nombreCompleto } from './pacientes.js';
import { ESTADOS_ORDEN, proponerInvitacion, enviarLote, quien } from './ordenes.js';
import { etiquetaDia } from './calendar.js';
import { plata } from './util.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function autorizado(req) {
  if (!config.panelClave) return false;
  const [tipo, dato] = String(req.get('authorization') || '').split(' ');
  if (tipo !== 'Basic' || !dato) return false;
  const clave = Buffer.from(dato, 'base64').toString().split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(clave).digest();
  const b = crypto.createHash('sha256').update(config.panelClave).digest();
  return crypto.timingSafeEqual(a, b);
}

function proteger(req, res, next) {
  if (!config.panelClave) return res.status(503).send('Falta configurar PANEL_CLAVE en Railway → Variables.');
  if (autorizado(req)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Dr. Adolfo", charset="UTF-8"').status(401).send('Necesitas la clave.');
}

const COLOR_ESTADO = {
  confirmada: 'ok', agendada: 'ok', enviada: 'espera', otro_horario: 'espera', propuesta: 'gris', no_va: 'no', error: 'no', descartada: 'gris',
};

function pagina(titulo, cuerpo, activo = '') {
  const link = (href, txt, id) => `<a href="${href}" class="${activo === id ? 'activo' : ''}">${txt}</a>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titulo)} · Dr. Adolfo</title>
<style>
:root{--verde:#375A3B;--salvia:#A5C193;--crema:#F4F1EC;--borde:#E2DDD4;--texto:#1F2A20;--suave:#6B7468;--ok:#2E7D4F;--espera:#B7791F;--no:#B23B3B}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--texto);background:var(--crema)}
header{background:var(--verde);color:#fff;padding:14px 16px}header b{font-size:17px}nav{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
nav a{color:#fff;text-decoration:none;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,.12);font-size:14px}nav a.activo{background:#fff;color:var(--verde)}
main{max-width:980px;margin:0 auto;padding:16px}h1{font-size:20px;margin:6px 0 12px}h2{font-size:16px;margin:20px 0 8px}
.caja{background:#fff;border:1px solid var(--borde);border-radius:12px;padding:14px;margin-bottom:14px}
.cifras{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}.cifra{background:#fff;border:1px solid var(--borde);border-radius:12px;padding:12px}
.cifra b{display:block;font-size:24px}.cifra span{color:var(--suave);font-size:13px}
.tabla{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--borde);vertical-align:top}th{color:var(--suave);font-weight:600;font-size:13px}
.chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.chip.ok{background:#E3F2E8;color:var(--ok)}.chip.espera{background:#FCF1DE;color:var(--espera)}.chip.no{background:#F8E3E3;color:var(--no)}.chip.gris{background:#EEE;color:#666}
.suave{color:var(--suave);font-size:13px}form.filtros{display:flex;gap:8px;flex-wrap:wrap;align-items:end}
label{font-size:13px;color:var(--suave);display:grid;gap:4px}select,input[type=text],textarea{font:inherit;padding:8px;border:1px solid var(--borde);border-radius:8px;background:#fff}
textarea{width:100%;min-height:140px}button,.boton{font:inherit;background:var(--verde);color:#fff;border:0;border-radius:8px;padding:9px 14px;cursor:pointer;text-decoration:none;display:inline-block}
button.secundario{background:#fff;color:var(--verde);border:1px solid var(--verde)}.aviso{background:#FCF1DE;border:1px solid #F0D9A8;border-radius:10px;padding:10px 12px;margin-bottom:12px}
.bien{background:#E3F2E8;border:1px solid #BFE0CA;border-radius:10px;padding:10px 12px;margin-bottom:12px}
</style></head><body><header><b>Dr. Adolfo Montenegro · Asistente</b><nav>
${link('/panel', 'Órdenes', 'ordenes')}${link('/panel/invitar', 'Invitar pacientes', 'invitar')}${link('/panel/pacientes', 'Cargar pacientes', 'pacientes')}
</nav></header><main>${cuerpo}</main></body></html>`;
}

const cuando = (o) => (o.fecha ? `${etiquetaDia(DateTime.fromISO(o.fecha, { zone: negocio.zonaHoraria }))} ${o.hora || ''}` : '—');
const TIPO = { agenda: 'Agenda', recaptura: 'Comenzar', control: 'Control' };
const haceCuanto = (sql) => DateTime.fromSQL(sql, { zone: 'utc' }).setLocale('es').toRelative();

function ultimaRespuesta(tel) {
  const ult = getHistorial(tel, 10).filter((m) => m.rol === 'user').at(-1);
  return ult ? ult.texto.slice(0, 80) : '';
}

export function rutasPanel(app) {
  const r = express.Router();
  r.use(proteger, express.urlencoded({ extended: false, limit: '2mb' }));

  // --------------------------------------------------------------- Órdenes
  r.get('/', (_req, res) => {
    const ordenes = ordenesRecientes(30).filter((o) => o.estado !== 'descartada');
    const contar = (...e) => ordenes.filter((o) => e.includes(o.estado)).length;
    const cifras = [
      ['Esperando respuesta', contar('enviada', 'otro_horario')],
      ['Confirmaron / agendaron', contar('confirmada', 'agendada')],
      ['No van', contar('no_va')],
      ['Con problema', contar('error')],
    ];
    const filas = ordenes
      .map(
        (o) => `<tr><td><b>${esc(quien(o.telefono))}</b><div class="suave">+${esc(o.telefono)}</div></td><td>${TIPO[o.tipo]}</td>
<td>${esc(cuando(o))}</td><td><span class="chip ${COLOR_ESTADO[o.estado] || 'gris'}">${esc(ESTADOS_ORDEN[o.estado] || o.estado)}</span>
${o.detalle ? `<div class="suave">${esc(o.detalle)}</div>` : ''}</td><td class="suave">${esc(ultimaRespuesta(o.telefono))}</td><td class="suave">${esc(haceCuanto(o.creado))}</td></tr>`
      )
      .join('');
    res.send(
      pagina(
        'Órdenes',
        `<h1>Órdenes de los últimos 30 días</h1>
<div class="cifras">${cifras.map(([t, n]) => `<div class="cifra"><b>${n}</b><span>${t}</span></div>`).join('')}</div>
<h2>Detalle</h2><div class="caja tabla">${
          filas
            ? `<table><thead><tr><th>Paciente</th><th>Tipo</th><th>Hora</th><th>Estado</th><th>Último mensaje del paciente</th><th>Creada</th></tr></thead><tbody>${filas}</tbody></table>`
            : '<p class="suave">Todavía no hay órdenes. Escríbele al asistente por WhatsApp ("agenda a Yasna y a Jaime") o invita pacientes desde aquí.</p>'
        }</div>`,
        'ordenes'
      )
    );
  });

  // -------------------------------------------------------------- Invitar
  r.get('/invitar', (req, res) => {
    const estado = ESTADOS[req.query.estado] ? req.query.estado : 'presupuesto_pendiente';
    const q = String(req.query.q || '').trim();
    const sinTilde = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const ultimas = {};
    for (const o of ordenesRecientes(60)) if (!ultimas[o.telefono] && o.estado !== 'descartada') ultimas[o.telefono] = o;
    const lista = listPacientes().filter((p) => p.estado === estado && (!q || sinTilde(`${p.tratamientos} ${p.nombre} ${p.apellidos}`).includes(sinTilde(q))));
    const filas = lista
      .map((p) => {
        const u = ultimas[p.telefono];
        return `<tr><td><input type="checkbox" name="tel" value="${esc(p.telefono)}" ${u ? '' : 'checked'}></td>
<td><b>${esc(nombreCompleto(p))}</b><div class="suave">+${esc(p.telefono)}</div></td><td>${esc(p.tratamientos || '—')}</td>
<td>${p.presupuesto ? plata(p.presupuesto) : '—'}</td><td class="suave">${esc(p.plan_generado || '—')}</td>
<td>${u ? `<span class="chip ${COLOR_ESTADO[u.estado] || 'gris'}">${esc(ESTADOS_ORDEN[u.estado])}</span><div class="suave">${esc(haceCuanto(u.creado))}</div>` : '<span class="suave">—</span>'}</td></tr>`;
      })
      .join('');
    res.send(
      pagina(
        'Invitar pacientes',
        `<h1>Invitar pacientes</h1>
<div class="caja"><form class="filtros" method="get">
<label>Estado<select name="estado">${Object.entries(ESTADOS)
          .map(([k, v]) => `<option value="${k}" ${k === estado ? 'selected' : ''}>${v}</option>`)
          .join('')}</select></label>
<label>Buscar en tratamiento o nombre<input type="text" name="q" value="${esc(q)}" placeholder="periodontal, encías sanas…"></label>
<button class="secundario">Filtrar</button></form></div>
<form method="post" action="/panel/invitar"><div class="caja">
<p class="suave">${lista.length} paciente(s). Vienen marcados los que no han recibido nada en los últimos 60 días.</p>
<label>Qué mensaje mandar<select name="tipo"><option value="recaptura">Invitar a comenzar su tratamiento</option><option value="control">Invitar a control</option></select></label>
<div class="tabla"><table><thead><tr><th></th><th>Paciente</th><th>Tratamiento</th><th>Presupuesto</th><th>Plan</th><th>Última orden</th></tr></thead><tbody>${
          filas || '<tr><td colspan="6" class="suave">No hay pacientes con ese filtro.</td></tr>'
        }</tbody></table></div>
<p><button>Revisar antes de enviar</button></p></div></form>`,
        'invitar'
      )
    );
  });

  r.post('/invitar', (req, res) => {
    const tels = [].concat(req.body.tel || []);
    if (!tels.length) return res.send(pagina('Invitar', '<div class="aviso">No marcaste a nadie.</div><a class="boton" href="/panel/invitar">Volver</a>', 'invitar'));
    const { lote, cantidad, nombres } = proponerInvitacion(req.body.tipo === 'control' ? 'control' : 'recaptura', tels);
    const que = req.body.tipo === 'control' ? 'a control' : 'a comenzar su tratamiento';
    res.send(
      pagina(
        'Confirmar envío',
        `<h1>¿Envío?</h1><div class="caja"><p>Le voy a escribir a <b>${cantidad}</b> paciente(s) para invitarlos ${que}:</p>
<p>${nombres.map(esc).join('<br>')}</p>
<form method="post" action="/panel/invitar/enviar"><input type="hidden" name="lote" value="${esc(lote)}">
<button>Sí, enviar</button> <a class="boton" style="background:#fff;color:var(--verde);border:1px solid var(--verde)" href="/panel/invitar">Cancelar</a></form></div>`,
        'invitar'
      )
    );
  });

  r.post('/invitar/enviar', async (req, res) => {
    const lote = String(req.body.lote || '');
    const r1 = await enviarLote(lote).catch((e) => ({ error: e.message }));
    if (r1.error) return res.send(pagina('Invitar', `<div class="aviso">${esc(r1.error)}</div><a class="boton" href="/panel/invitar">Volver</a>`, 'invitar'));
    const fallos = r1.fallidos.map((f) => `<li>${esc(f.paciente)}: ${esc(f.error)}</li>`).join('');
    res.send(
      pagina(
        'Enviado',
        `<div class="bien">Listo: se enviaron ${r1.enviados} invitación(es). Las respuestas las va tomando el asistente y las ves en Órdenes.</div>
${fallos ? `<div class="aviso">No se pudo enviar a:<ul>${fallos}</ul></div>` : ''}
<a class="boton" href="/panel">Ver órdenes</a>`,
        'invitar'
      )
    );
  });

  // ------------------------------------------------------------- Pacientes
  r.get('/pacientes', (_req, res) => {
    const lista = listPacientes();
    const porEstado = Object.entries(ESTADOS)
      .map(([k, v]) => `<div class="cifra"><b>${lista.filter((p) => p.estado === k).length}</b><span>${v}</span></div>`)
      .join('');
    res.send(
      pagina(
        'Cargar pacientes',
        `<h1>Pacientes</h1><div class="cifras">${porEstado}</div>
<h2>Cargar o actualizar la lista</h2><div class="caja">
<p class="suave">Sube el CSV con las columnas Celular, Nombre, Apellidos, RUT, Correo, Nacimiento, Estado y Tratamientos. Si un celular ya está, se actualiza; nadie se borra.</p>
<form method="post" action="/panel/pacientes"><p><input type="file" accept=".csv,text/csv" id="archivo"></p>
<textarea name="csv" id="csv" placeholder="…o pega aquí el contenido del CSV"></textarea><p><button>Cargar</button></p></form></div>
<script>document.getElementById('archivo').addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;const r=new FileReader();r.onload=()=>{document.getElementById('csv').value=r.result};r.readAsText(f,'utf-8')})</script>`,
        'pacientes'
      )
    );
  });

  r.post('/pacientes', (req, res) => {
    const r1 = importarCsv(String(req.body.csv || ''));
    const saltados = r1.saltados.map((s) => `<li>Fila ${s.fila}: ${esc(s.motivo)}</li>`).join('');
    res.send(
      pagina(
        'Pacientes cargados',
        `<div class="bien">Listo: ${r1.nuevos} paciente(s) nuevos y ${r1.actualizados} actualizados.</div>
${saltados ? `<div class="aviso">Estas filas no se cargaron (el asistente no podrá reconocerlos):<ul>${saltados}</ul></div>` : ''}
<a class="boton" href="/panel/pacientes">Volver</a>`,
        'pacientes'
      )
    );
  });

  app.use('/panel', r);
}
