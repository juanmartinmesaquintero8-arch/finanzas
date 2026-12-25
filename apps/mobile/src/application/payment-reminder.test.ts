import { addDaysUTC, nextPaymentDate } from '@finanzas/domain';
import { describe, expect, it } from 'vitest';
import { buildPaymentReminder } from './payment-reminder';

const NOW = new Date('2026-12-10T15:04:05Z');
const build = (over: Partial<{ id: string; name: string; dueDay: number }> = {}, now = NOW) =>
  buildPaymentReminder({ id: 'tarjeta-1', name: 'Visa Azul', dueDay: 18, ...over }, now);

/** Las líneas lógicas del archivo: se unen las que el estándar partió a 75 octetos. */
const lines = (text: string) => text.replace(/\r\n /g, '').split('\r\n');
const valuesOf = (text: string, key: string) => lines(text).filter((l) => l.startsWith(`${key}:`)).map((l) => l.slice(key.length + 1));
const value = (text: string, key: string) => valuesOf(text, key)[0];
const octets = (line: string) => new TextEncoder().encode(line).length;
/** Lo que lee un calendario al quitar los escapes. */
const unescapeText = (text: string) => text.replace(/\\([\\;,nN])/g, (_, c: string) => (c.toLowerCase() === 'n' ? '\n' : c));

/** Los eventos del archivo, en orden. */
const events = (text: string) =>
  text.split('BEGIN:VEVENT\r\n').slice(1).map((event) => ({
    start: value(event, 'DTSTART')!.replace(/^(\d{4})(\d\d)(\d\d)T.*$/, '$1-$2-$3'),
    rrule: value(event, 'RRULE')!,
    title: unescapeText(value(event, 'SUMMARY')!),
  }));

const DAY_MS = 86_400_000;
const plus = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/** El calendario día por día desde `start`, con la posición de cada día desde el comienzo y desde el final de su mes. */
function calendar(start: string, days: number) {
  return Array.from({ length: days }, (_, k) => {
    const day = plus(start, k);
    let toEnd = -1;
    while (plus(day, -toEnd).slice(0, 7) === day.slice(0, 7)) toEnd--;
    return { day, fromStart: Number(day.slice(8)), toEnd };
  });
}

/** Días en que suena una regla, recorriendo el calendario: sin reutilizar la cuenta de la app. */
function occurrences(rrule: string, days: ReturnType<typeof calendar>): string[] {
  const monthDay = Number(/^FREQ=MONTHLY;BYMONTHDAY=(-?\d+)$/.exec(rrule)![1]);
  return days.filter((d) => monthDay === d.fromStart || monthDay === d.toEnd).map((d) => d.day);
}

describe('buildPaymentReminder', () => {
  it('es un calendario estándar: estructura, fin de línea CRLF y fecha de creación en UTC', () => {
    const { text } = build();
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(lines(text).slice(0, 4)).toEqual(['BEGIN:VCALENDAR', 'VERSION:2.0', expect.stringMatching(/^PRODID:/), 'CALSCALE:GREGORIAN']);
    expect(valuesOf(text, 'BEGIN')).toEqual(['VCALENDAR', ...Array(3).fill(['VEVENT', 'VALARM']).flat()]);
    expect(valuesOf(text, 'END')).toEqual([...Array(3).fill(['VALARM', 'VEVENT']).flat(), 'VCALENDAR']);
    expect(value(text, 'DTSTAMP')).toBe('20261210T150405Z');
    expect(value(text, 'LAST-MODIFIED')).toBe('20261210T150405Z');
  });

  it('son tres eventos mensuales a las 9:00 hora del celular (sin Z ni zona), cada uno en su día: no depende de los avisos del calendario', () => {
    const { text } = build();
    expect(events(text)).toEqual([
      { start: '2026-12-13', rrule: 'FREQ=MONTHLY;BYMONTHDAY=13', title: 'En 5 días vence el pago de Visa Azul' },
      { start: '2026-12-17', rrule: 'FREQ=MONTHLY;BYMONTHDAY=17', title: 'Mañana vence el pago de Visa Azul' },
      { start: '2026-12-18', rrule: 'FREQ=MONTHLY;BYMONTHDAY=18', title: 'Hoy es el último día para pagar Visa Azul' },
    ]);
    expect(valuesOf(text, 'DTSTART').every((v) => v.endsWith('T090000'))).toBe(true);
    expect(text).not.toContain('TZID');
    expect(valuesOf(text, 'TRIGGER')).toEqual(['PT0S', 'PT0S', 'PT0S']);
    expect(valuesOf(text, 'ACTION')).toEqual(['DISPLAY', 'DISPLAY', 'DISPLAY']);
  });

  it('no lleva montos', () => {
    const { text } = build();
    expect(valuesOf(text, 'DESCRIPTION').filter((v) => v === 'Abre Mis Finanzas para ver cuánto pagar.')).toHaveLength(3);
    expect(text).not.toContain('$');
  });

  it.each([
    ['hoy es el día de pago: hoy cuenta; los otros dos, desde el mes siguiente', 18, '2026-12-18T15:00:00Z', ['2027-01-13', '2027-01-17', '2026-12-18']],
    ['faltan 3 días: el de 5 días ya pasó este mes', 18, '2026-12-15T15:00:00Z', ['2027-01-13', '2026-12-17', '2026-12-18']],
    ['el día es el de Colombia, no el de UTC', 18, '2026-12-19T03:00:00Z', ['2027-01-13', '2027-01-17', '2026-12-18']],
    ['pago el 3: el de 5 días cae al final del mes anterior', 3, '2027-02-20T15:00:00Z', ['2027-02-26', '2027-03-02', '2027-03-03']],
    ['31 en febrero', 31, '2027-02-10T15:00:00Z', ['2027-02-23', '2027-02-27', '2027-02-28']],
    ['31 en un mes de 30', 31, '2027-04-30T15:00:00Z', ['2027-05-26', '2027-05-30', '2027-04-30']],
  ])('%s', (_, dueDay, now, starts) => {
    expect(events(build({ dueDay }, new Date(now)).text).map((e) => e.start)).toEqual(starts);
  });

  it.each([
    [28, [23, 27, 28]],
    [6, [1, 5, 6]],
    [5, [-1, 4, 5]],
    [1, [-5, -1, 1]],
    [31, [-6, -2, -1]],
    [30, [-7, -3, -2]],
    [29, [-8, -4, -3]],
  ])('pago el %i: los tres caen en %j (negativo: contando desde el final del mes)', (dueDay, monthDays) => {
    expect(events(build({ dueDay }).text).map((e) => e.rrule)).toEqual(monthDays.map((d) => `FREQ=MONTHLY;BYMONTHDAY=${d}`));
  });

  it.each([29, 30])('pago el %i: dice la fecha y no cuántos días faltan, porque en los meses cortos suena un poco antes', (dueDay) => {
    const titles = events(build({ dueDay }).text).map((e) => e.title);
    expect(titles).toEqual(Array(3).fill(`El pago de Visa Azul vence el ${dueDay} (en febrero, el último día)`));
  });

  it('para todo día de pago y 36 meses, suena una vez por cada fecha de pago de la app, nunca después, y el texto es cierto', () => {
    const AHEAD = [5, 1, 0];
    for (const today of ['2027-01-01', '2027-01-29', '2027-02-24', '2027-04-30']) {
      const days = calendar(today, 1_100);
      for (let dueDay = 1; dueDay <= 31; dueDay++) {
        const dues: string[] = [];
        for (let due = nextPaymentDate(new Date(today), dueDay); dues.length < 38; due = nextPaymentDate(addDaysUTC(due, 1), dueDay)) dues.push(due.toISOString().slice(0, 10));
        events(build({ dueDay }, new Date(`${today}T15:00:00Z`)).text).forEach(({ start, rrule, title }, i) => {
          const context = `pago ${dueDay}, ${AHEAD[i]} días antes, desde ${today}`;
          const rings = occurrences(rrule, days);
          expect(start, context).toBe(rings[0]);
          const last = rings.at(-1)!;
          if (dueDay <= 28 || dueDay === 31) {
            expect(rings, context).toEqual(dues.map((due) => plus(due, -AHEAD[i]!)).filter((d) => d >= today && d <= last));
            expect(title).toMatch([/^En 5 días/, /^Mañana/, /^Hoy/][i]!);
          } else {
            // Uno por mes, en el mes del pago y de 0 a 2 días antes de lo previsto.
            for (const ring of rings) {
              const due = dues.find((d) => d.slice(0, 7) === ring.slice(0, 7))!;
              const early = (Date.parse(due) - Date.parse(ring)) / DAY_MS - AHEAD[i]!;
              expect(early, `${context}: ${ring}`).toBeGreaterThanOrEqual(0);
              expect(early, `${context}: ${ring}`).toBeLessThanOrEqual(2);
            }
            expect(new Set(rings.map((d) => d.slice(0, 7))).size, context).toBe(rings.length);
          }
          expect(rings.length, context).toBeGreaterThanOrEqual(36);
        });
      }
    }
  });

  it('un nombre con coma, punto y coma, barra y salto de línea no daña el archivo', () => {
    const { text } = build({ name: 'Visa, la; de\\casa\r\nEND:VEVENT' });
    expect(value(text, 'SUMMARY')).toBe('En 5 días vence el pago de Visa\\, la\\; de\\\\casa\\nEND:VEVENT');
    expect(valuesOf(text, 'END').filter((v) => v === 'VEVENT')).toHaveLength(3);
  });

  it('quita los caracteres de control, que el estándar no permite', () => {
    expect(value(build({ name: 'Vi\u0000sa\u0007 Azul\u007f' }).text, 'SUMMARY')).toBe('En 5 días vence el pago de Visa Azul');
  });

  it.each(['\u2028', '\u2029', '\u0085', '\t', '\u000b'])('un separador que algunos lectores toman por fin de línea (%j) queda como un espacio', (separator) => {
    expect(value(build({ name: `Visa${separator}Azul` }).text, 'SUMMARY')).toBe('En 5 días vence el pago de Visa Azul');
  });

  it('quita también los controles C1', () => {
    expect(value(build({ name: 'Visa\u0090 Azul\u009f' }).text, 'SUMMARY')).toBe('En 5 días vence el pago de Visa Azul');
  });

  it.each([
    ['emojis y tildes', 'Crédito 💳🇨🇴 año ñandú '.repeat(3) + '💳💳'],
    ['80 caracteres de 4 octetos', '💳'.repeat(80)],
    ['largo sin espacios', 'A'.repeat(80)],
    ['comas hasta el borde', 'á,;'.repeat(26)],
  ])('nombre largo (%s): líneas de máximo 75 octetos, sin partir caracteres, y se lee igual', (_, name) => {
    const { text } = build({ name });
    const physical = text.split('\r\n');
    expect(physical.some((l) => l.startsWith(' '))).toBe(true);
    for (const line of physical) {
      expect(octets(line)).toBeLessThanOrEqual(75);
      expect(line).not.toMatch(/\p{Surrogate}/u); // Ningún carácter quedó partido en dos.
    }
    expect(unescapeText(value(text, 'SUMMARY')!)).toBe(`En 5 días vence el pago de ${name}`);
  });

  it('cada recordatorio tiene su identificador, siempre el mismo aunque cambien el nombre, el día o la fecha', () => {
    const uids = valuesOf(build().text, 'UID');
    expect(new Set(uids).size).toBe(3);
    for (const uid of uids) expect(uid).toContain('tarjeta-1');
    expect(valuesOf(build({ name: 'Otra', dueDay: 30 }, new Date('2027-03-01T00:00:00Z')).text, 'UID')).toEqual(uids);
    for (const other of valuesOf(build({ id: 'tarjeta-2' }).text, 'UID')) expect(uids).not.toContain(other);
  });

  it.each([
    ['Visa Azul', 'recordatorio-pago-visa-azul.ics'],
    ['Crédito Ñandú / Año: 2026', 'recordatorio-pago-credito-nandu-ano-2026.ics'],
    ['../../etc', 'recordatorio-pago-etc.ics'],
    ['💳', 'recordatorio-pago-tarjeta.ics'],
    ['A'.repeat(80), `recordatorio-pago-${'a'.repeat(40)}.ics`],
  ])('el archivo de «%s» se llama %s', (name, fileName) => {
    expect(build({ name }).fileName).toBe(fileName);
  });
});
