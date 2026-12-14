import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { normalizarRut, normalizarFechaNacimiento, correoValido, plata } from '../src/util.js';
import { calcularHoras, dentroDeHorario } from '../src/calendar.js';
import { parsearWebhook, ventanaAbierta } from '../src/whatsapp.js';
import { armarMensajes } from '../src/agente.js';

const Z = 'America/Santiago';

test('RUT chileno', () => {
  assert.equal(normalizarRut('11111111-1'), '11.111.111-1');
  assert.equal(normalizarRut('12.345.678-5'), '12.345.678-5');
  assert.equal(normalizarRut('12345678-9'), null);
  assert.equal(normalizarRut('7.775.155-k'), normalizarRut('7775155K'));
  assert.equal(normalizarRut('abc'), null);
});

test('fecha de nacimiento, correo y plata', () => {
  assert.equal(normalizarFechaNacimiento('15/03/1990'), '1990-03-15');
  assert.equal(normalizarFechaNacimiento('1990-03-15'), '1990-03-15');
  assert.equal(normalizarFechaNacimiento('ayer'), null);
  assert.ok(correoValido('ana@gmail.com'));
  assert.ok(!correoValido('ana@gmail'));
  assert.equal(plata(35000), '$35.000');
});

test('horas: nunca hoy, sin feriados ni fines de semana, pegadas a pacientes', () => {
  const ahora = DateTime.fromISO('2026-12-06T21:00', { zone: Z }); // domingo noche
  const ocupadosLista = [
    { start: '2026-12-07T15:00:00-03:00', end: '2026-12-07T16:00:00-03:00' }, // lunes, ya hay paciente
  ];
  const dias = calcularHoras({ ahora, duracionMin: 45, ocupadosLista });
  assert.ok(dias.length > 0 && dias.length <= 3);
  for (const d of dias) {
    assert.notEqual(d.fecha, '2026-12-06'); // hoy no
    assert.notEqual(d.fecha, '2026-12-08'); // feriado
    const wd = DateTime.fromISO(d.fecha, { zone: Z }).weekday;
    assert.ok(wd <= 5, 'no ofrece fin de semana');
    assert.ok(d.horas.length <= 3);
  }
  const lunes = dias.find((d) => d.fecha === '2026-12-07');
  assert.ok(lunes, 'prefiere el lunes que ya tiene paciente');
  assert.ok(lunes.horas.some((h) => h.hora === '16:00'), 'ofrece la hora pegada al paciente');
  for (const h of lunes.horas) {
    const s = DateTime.fromISO(h.inicio);
    const e = s.plus({ minutes: 45 });
    const choca = s < DateTime.fromISO('2026-12-07T16:00:00-03:00') && e > DateTime.fromISO('2026-12-07T15:00:00-03:00');
    assert.ok(!choca, `no choca con el paciente (${h.hora})`);
  }
  // Las etiquetas vienen en español
  assert.match(lunes.etiqueta, /^Lunes 7 de diciembre$/);
});

test('horas desde una fecha pedida', () => {
  const ahora = DateTime.fromISO('2026-12-06T10:00', { zone: Z });
  const dias = calcularHoras({ ahora, duracionMin: 60, ocupadosLista: [], desdeFecha: '2026-12-10' });
  assert.ok(dias.every((d) => d.fecha >= '2026-12-10'));
});

test('dentro de horario', () => {
  const ahora = DateTime.fromISO('2026-12-06T10:00', { zone: Z });
  assert.equal(dentroDeHorario('2026-12-07T16:00:00-03:00', 45, ahora), null);
  assert.match(dentroDeHorario('2026-12-06T16:00:00-03:00', 45, ahora), /mismo día/);
  assert.match(dentroDeHorario('2026-12-07T08:00:00-03:00', 45, ahora), /fuera del horario/);
  assert.match(dentroDeHorario('2026-12-07T12:30:00-03:00', 45, ahora), /fuera del horario/); // se pasa de las 13:00
  assert.match(dentroDeHorario('2026-12-08T16:00:00-03:00', 45, ahora), /no hay atención/);
});

test('webhook de Meta: texto, anuncio, botón e imagen', () => {
  const body = {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              contacts: [{ wa_id: '56911112222', profile: { name: 'Camila' } }],
              messages: [
                {
                  from: '56911112222', id: 'w1', type: 'text', text: { body: 'hola valor' },
                  referral: { headline: 'Encías sanas', body: 'Evalúate', source_type: 'ad' },
                },
                { from: '56911112222', id: 'w2', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'conf_3', title: 'Confirmo' } } },
                { from: '56911112222', id: 'w3', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg' } },
              ],
            },
          },
        ],
      },
    ],
  };
  const ev = parsearWebhook(body);
  assert.equal(ev.length, 3);
  assert.equal(ev[0].nombre, 'Camila');
  assert.equal(ev[0].referral.headline, 'Encías sanas');
  assert.equal(ev[1].botonId, 'conf_3');
  assert.equal(ev[1].texto, 'Confirmo');
  assert.equal(ev[2].media.id, 'm1');
});

test('ventana de 24 h', () => {
  const ahora = new Date('2026-12-06T12:00:00Z');
  assert.ok(ventanaAbierta('2026-12-06T01:00:00Z', ahora));
  assert.ok(!ventanaAbierta('2026-12-05T11:00:00Z', ahora));
  assert.ok(!ventanaAbierta(null, ahora));
});

test('historial alterna user/assistant y parte con user', () => {
  const m = armarMensajes([
    { rol: 'assistant', texto: 'Hola, te escribimos' },
    { rol: 'user', texto: 'hola' },
    { rol: 'user', texto: 'cuánto sale?' },
    { rol: 'assistant', texto: 'La evaluación…' },
  ]);
  assert.deepEqual(m.map((x) => x.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(m[2].content, 'hola\ncuánto sale?');
});
