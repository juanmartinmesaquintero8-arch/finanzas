import { todayISO, type CardView } from '@finanzas/ui';
import { isoDay, parseDay } from './support';

/** Archivo de texto listo para descargar. */
export interface TextFile {
  text: string;
  fileName: string;
}

export type ReminderCard = Pick<CardView, 'id' | 'name' | 'dueDay'>;

interface Reminder {
  daysBefore: number;
  /** Lo que va antes del nombre de la tarjeta. */
  text: string;
}

/** Un evento por recordatorio, cada uno en su día: hay calendarios que descartan los avisos de dentro de un evento. */
const REMINDERS: readonly Reminder[] = [
  { daysBefore: 5, text: 'En 5 días vence el pago de' },
  { daysBefore: 1, text: 'Mañana vence el pago de' },
  { daysBefore: 0, text: 'Hoy es el último día para pagar' },
];
const DESCRIPTION = 'Abre Mis Finanzas para ver cuánto pagar.';

/** Todo mes tiene al menos estos días: hasta aquí el día de pago nunca se ajusta. */
const SHORTEST_MONTH = 28;
const LONGEST_MONTH = 31;
/** Largo máximo de una línea según el estándar, en octetos y sin el fin de línea. */
const MAX_LINE_OCTETS = 75;
const MAX_FILE_NAME = 40;

const encoder = new TextEncoder();

/** Texto libre dentro del archivo (RFC 5545, 3.3.11): se escapa lo que tiene significado y se quitan los controles. */
function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    // Separadores que algunos lectores toman por fin de línea: un espacio. Los demás controles se quitan.
    .replace(/[\t\u000b\u000c\u0085\u2028\u2029]/g, ' ')
    .replace(/[^\P{Cc}\n]/gu, '')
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
 * Día del mes en que suena: positivo desde el comienzo; negativo desde el final (-1 es el último día).
 * Con pago del 1 al 28, y el 31, es exacto todos los meses. Con pago el 29 o el 30 se cuenta desde el final como si todo
 * mes tuviera 31 días: en los más cortos suena 1 o 2 días antes de lo previsto, pero nunca se salta un mes ni llega tarde.
 * (La regla exacta necesita BYSETPOS, y un calendario que no la entienda repetiría el evento varios días seguidos.)
 */
function monthDayFor(dueDay: number, daysBefore: number): number {
  if (dueDay > SHORTEST_MONTH) return dueDay - daysBefore - LONGEST_MONTH - 1;
  const day = dueDay - daysBefore;
  return day > 0 ? day : day - 1;
}

/** Primera fecha con ese día del mes que no ha pasado; hoy cuenta. */
function firstDate(monthDay: number, today: Date): Date {
  const inMonth = (month: number) =>
    new Date(monthDay > 0 ? Date.UTC(today.getUTCFullYear(), month, monthDay) : Date.UTC(today.getUTCFullYear(), month + 1, monthDay + 1));
  const thisMonth = inMonth(today.getUTCMonth());
  return thisMonth >= today ? thisMonth : inMonth(today.getUTCMonth() + 1);
}

/** Lo que se lee al sonar. Con pago el 29 o el 30 se dice la fecha: «mañana» sería falso en los meses cortos. */
function titleFor({ name, dueDay }: ReminderCard, reminder: Reminder): string {
  if (dueDay > SHORTEST_MONTH && dueDay < LONGEST_MONTH) return `El pago de ${name} vence el ${dueDay} (en febrero, el último día)`;
  return `${reminder.text} ${name}`;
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

/** Un evento mensual a las 9:00, sin zona: suena a esa hora donde esté el celular. */
function eventLines(card: ReminderCard, reminder: Reminder, now: Date): string[] {
  const monthDay = monthDayFor(card.dueDay, reminder.daysBefore);
  const first = isoDay(firstDate(monthDay, parseDay(todayISO(now)))).replace(/-/g, '');
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const title = escapeText(titleFor(card, reminder));
  return [
    'BEGIN:VEVENT',
    // Siempre el mismo para la tarjeta y el recordatorio: un calendario que lo respete reemplaza el evento en vez de repetirlo.
    `UID:${escapeText(`pago-${card.id}-${reminder.daysBefore}@mis-finanzas`)}`,
    `DTSTAMP:${stamp}`,
    // Sin SEQUENCE: exigiría guardar cuántas veces se descargó. A igual SEQUENCE, gana el DTSTAMP más nuevo.
    `LAST-MODIFIED:${stamp}`,
    `DTSTART:${first}T090000`,
    `DTEND:${first}T093000`,
    `RRULE:FREQ=MONTHLY;BYMONTHDAY=${monthDay}`,
    `SUMMARY:${title}`,
    `DESCRIPTION:${escapeText(DESCRIPTION)}`,
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${title}`,
    'TRIGGER:PT0S',
    'END:VALARM',
    'END:VEVENT',
  ];
}

/**
 * Recordatorios mensuales del pago de una tarjeta, para el calendario del celular (iCalendar, RFC 5545).
 * Función pura: todo depende de la tarjeta y de `now`.
 * No lleva montos: cambian cada mes y el texto puede verse con la pantalla bloqueada.
 */
export function buildPaymentReminder(card: ReminderCard, now: Date): TextFile {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mis Finanzas//Recordatorio de pago//ES',
    'CALSCALE:GREGORIAN',
    ...REMINDERS.flatMap((reminder) => eventLines(card, reminder, now)),
    'END:VCALENDAR',
  ];
  return { text: lines.map((line) => `${fold(line)}\r\n`).join(''), fileName: fileNameFor(card.name) };
}
