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

/** Días en que un calendario repetiría el evento, según su RRULE, en los `months` meses desde `start` (AAAAMMDD). */
function occurrences(rrule: string, start: string, months: number): string[] {
  const rule = Object.fromEntries(rrule.split(';').map((p) => p.split('=') as [string, string]));
  expect(rule.FREQ).toBe('MONTHLY');
  const days = rule.BYMONTHDAY!.split(',').map(Number);
  const [y, m] = [Number(start.slice(0, 4)), Number(start.slice(4, 6)) - 1];
  return Array.from({ length: months }, (_, k) => {
    const last = new Date(Date.UTC(y, m + k + 1, 0)).getUTCDate();
    const valid = days.map((d) => (d < 0 ? last + 1 + d : d)).filter((d) => d <= last);
    const chosen = rule.BYSETPOS === '-1' ? valid.slice(-1) : valid;
    return chosen.map((d) => new Date(Date.UTC(y, m + k, d)).toISOString().slice(0, 10));
  }).flat();
}

describe('buildPaymentReminder', () => {
  it('es un calendario estándar: estructura, fin de línea CRLF y fecha de creación en UTC', () => {
    const { text } = build();
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(lines(text).slice(0, 4)).toEqual(['BEGIN:VCALENDAR', 'VERSION:2.0', expect.stringMatching(/^PRODID:/), 'CALSCALE:GREGORIAN']);
    expect(valuesOf(text, 'BEGIN')).toEqual(['VCALENDAR', 'VEVENT', 'VALARM', 'VALARM', 'VALARM']);
    expect(valuesOf(text, 'END')).toEqual(['VALARM', 'VALARM', 'VALARM', 'VEVENT', 'VCALENDAR']);
    expect(value(text, 'DTSTAMP')).toBe('20261210T150405Z');
    expect(value(text, 'LAST-MODIFIED')).toBe('20261210T150405Z');
  });

  it('cada mes a las 9:00 hora del celular (sin Z ni zona), con tres avisos', () => {
    const { text } = build();
    expect(value(text, 'DTSTART')).toBe('20261218T090000');
    expect(text).not.toContain('TZID');
    expect(value(text, 'RRULE')).toBe('FREQ=MONTHLY;BYMONTHDAY=18');
    expect(valuesOf(text, 'TRIGGER')).toEqual(['-P5D', '-P1D', 'PT0S']);
    expect(valuesOf(text, 'ACTION')).toEqual(['DISPLAY', 'DISPLAY', 'DISPLAY']);
  });

  it('dice qué tarjeta pagar y no lleva montos', () => {
    const { text } = build();
    expect(value(text, 'SUMMARY')).toBe('Último día para pagar Visa Azul');
    // El evento y, dentro de cada aviso, lo que muestra el celular.
    expect(valuesOf(text, 'DESCRIPTION')).toEqual(['Abre Mis Finanzas para ver cuánto pagar.', ...Array(3).fill('Último día para pagar Visa Azul')]);
    expect(text).not.toContain('$');
  });

  it.each([
    ['hoy es el día de pago: empieza hoy', 18, '2026-12-18T15:00:00Z', '20261218'],
    ['ya pasó este mes: el siguiente, en el año nuevo', 18, '2026-12-19T15:00:00Z', '20270118'],
    ['el día es el de Colombia, no el de UTC', 18, '2026-12-19T03:00:00Z', '20261218'],
    ['31 en febrero: el último día', 31, '2027-02-10T15:00:00Z', '20270228'],
    ['30 en febrero bisiesto: el 29', 30, '2028-02-10T15:00:00Z', '20280229'],
    ['31 en un mes de 30', 31, '2027-04-30T15:00:00Z', '20270430'],
  ])('%s', (_, dueDay, now, start) => {
    expect(value(build({ dueDay }, new Date(now)).text, 'DTSTART')).toBe(`${start}T090000`);
  });

  it.each([
    [29, 'FREQ=MONTHLY;BYMONTHDAY=28,29;BYSETPOS=-1'],
    [30, 'FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1'],
    [31, 'FREQ=MONTHLY;BYMONTHDAY=-1'],
  ])('el %s cae el último día en los meses más cortos', (dueDay, rule) => {
    expect(value(build({ dueDay }).text, 'RRULE')).toBe(rule);
  });

  it('para cualquier día de pago, se repite justo en las fechas de pago de la app (24 meses, con año bisiesto)', () => {
    const now = new Date('2027-01-05T15:00:00Z');
    for (let dueDay = 1; dueDay <= 31; dueDay++) {
      const { text } = build({ dueDay }, now);
      let due = nextPaymentDate(new Date('2027-01-05T00:00:00Z'), dueDay);
      const expected = Array.from({ length: 24 }, () => {
        const day = due.toISOString().slice(0, 10);
        due = nextPaymentDate(addDaysUTC(due, 1), dueDay);
        return day;
      });
      expect(occurrences(value(text, 'RRULE')!, value(text, 'DTSTART')!, 24)).toEqual(expected);
    }
  });

  it('un nombre con coma, punto y coma, barra y salto de línea no daña el archivo', () => {
    const { text } = build({ name: 'Visa, la; de\\casa\r\nEND:VEVENT' });
    expect(value(text, 'SUMMARY')).toBe('Último día para pagar Visa\\, la\\; de\\\\casa\\nEND:VEVENT');
    expect(valuesOf(text, 'END').filter((v) => v === 'VEVENT')).toHaveLength(1);
  });

  it('quita los caracteres de control, que el estándar no permite', () => {
    expect(value(build({ name: 'Vi\u0000sa\u0007 Azul\u007f' }).text, 'SUMMARY')).toBe('Último día para pagar Visa Azul');
  });

  it.each(['\u2028', '\u2029', '\u0085', '\t', '\u000b'])('un separador que algunos lectores toman por fin de línea (%j) queda como un espacio', (separator) => {
    expect(value(build({ name: `Visa${separator}Azul` }).text, 'SUMMARY')).toBe('Último día para pagar Visa Azul');
  });

  it('quita también los controles C1', () => {
    expect(value(build({ name: 'Visa\u0090 Azul\u009f' }).text, 'SUMMARY')).toBe('Último día para pagar Visa Azul');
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
    expect(unescapeText(value(text, 'SUMMARY')!)).toBe(`Último día para pagar ${name}`);
  });

  it('el identificador es siempre el mismo para una tarjeta, aunque cambien el nombre, el día o la fecha', () => {
    const uid = value(build().text, 'UID');
    expect(uid).toContain('tarjeta-1');
    expect(value(build({ name: 'Otra', dueDay: 5 }, new Date('2027-03-01T00:00:00Z')).text, 'UID')).toBe(uid);
    expect(value(build({ id: 'tarjeta-2' }).text, 'UID')).not.toBe(uid);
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
