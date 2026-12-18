import { nextPaymentDate } from '@finanzas/domain';
import { todayISO, type CardView } from '@finanzas/ui';
import { isoDay, parseDay } from './support';

/** Archivo de texto listo para descargar. */
export interface TextFile {
  text: string;
  fileName: string;
}

export type ReminderCard = Pick<CardView, 'id' | 'name' | 'dueDay'>;

/** Cuándo suena: 5 días antes, 1 día antes y a la hora del evento. */
const ALARMS = ['-P5D', '-P1D', 'PT0S'];
const DESCRIPTION = 'Abre Mis Finanzas para ver cuánto pagar.';

/** Todo mes tiene al menos estos días: hasta aquí el día de pago nunca se ajusta. */
const SHORTEST_MONTH = 28;
/** Largo máximo de una línea según el estándar, en octetos y sin el fin de línea. */
const MAX_LINE_OCTETS = 75;
const MAX_FILE_NAME = 40;

const encoder = new TextEncoder();

/** Texto libre dentro del archivo (RFC 5545, 3.3.11): se escapa lo que tiene significado y se quitan los controles. */
function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\n/g, '\\n');
}

/** Parte una línea larga (RFC 5545, 3.1) sin cortar un carácter: cada continuación empieza con un espacio, que también cuenta. */
function fold(line: string): string {
  let out = '';
  let used = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (used + size > MAX_LINE_OCTETS) {
      out += '\r\n ';
      used = 1;
    }
    out += char;
    used += size;
  }
  return out;
}

/**
 * Cada mes el día de pago; si el mes es más corto, su último día, como las fechas de pago de la app.
 * Con `BYMONTHDAY=31` a secas, el calendario se saltaría los meses de 30: se toma el último que exista desde el 28.
 */
function monthlyRule(dueDay: number): string {
  if (dueDay <= SHORTEST_MONTH) return `FREQ=MONTHLY;BYMONTHDAY=${dueDay}`;
  const days = Array.from({ length: dueDay - SHORTEST_MONTH + 1 }, (_, i) => SHORTEST_MONTH + i);
  return `FREQ=MONTHLY;BYMONTHDAY=${days.join(',')};BYSETPOS=-1`;
}

function fileNameFor(cardName: string): string {
  const slug = cardName
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, MAX_FILE_NAME)
    .replace(/-$/, '');
  return `recordatorio-pago-${slug || 'tarjeta'}.ics`;
}

/**
 * Recordatorio mensual del pago de una tarjeta, para el calendario del celular (iCalendar, RFC 5545).
 * Función pura: todo depende de la tarjeta y de `now`. Las horas van sin zona, así suena a las 9:00 donde esté el celular.
 * No lleva montos: cambian cada mes y el texto puede verse con la pantalla bloqueada.
 */
export function buildPaymentReminder(card: ReminderCard, now: Date): TextFile {
  const first = isoDay(nextPaymentDate(parseDay(todayISO(now)), card.dueDay)).replace(/-/g, '');
  const title = escapeText(`Último día para pagar ${card.name}`);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mis Finanzas//Recordatorio de pago//ES',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    // Siempre el mismo para la tarjeta: un calendario que lo respete reemplaza el evento en vez de repetirlo.
    `UID:${escapeText(`pago-${card.id}@mis-finanzas`)}`,
    `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
    `DTSTART:${first}T090000`,
    `DTEND:${first}T093000`,
    `RRULE:${monthlyRule(card.dueDay)}`,
    `SUMMARY:${title}`,
    `DESCRIPTION:${escapeText(DESCRIPTION)}`,
    'TRANSP:TRANSPARENT',
    ...ALARMS.flatMap((trigger) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, `TRIGGER:${trigger}`, 'END:VALARM']),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return { text: lines.map((line) => `${fold(line)}\r\n`).join(''), fileName: fileNameFor(card.name) };
}
