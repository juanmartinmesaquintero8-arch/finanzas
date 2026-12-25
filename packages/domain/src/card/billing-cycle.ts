import { daysInMonthUTC, startOfDayUTC } from '../shared/date';
import type { CutInput } from './cut-schedule';

/** Fecha con el día `day` (ajustado a fin de mes) del mes `month` (0-11, admite desbordes) del año `year`. */
export function dateInMonth(year: number, month: number, day: number): Date {
  const normalizedYear = year + Math.floor(month / 12);
  const normalizedMonth = ((month % 12) + 12) % 12;
  return new Date(Date.UTC(normalizedYear, normalizedMonth, Math.min(day, daysInMonthUTC(normalizedYear, normalizedMonth))));
}

/** Mes absoluto (año·12 + mes 0-11) de una fecha. */
export function monthIndexOf(date: Date): number {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function inMonthIndex(index: number, day: number): Date {
  return dateInMonth(Math.floor(index / 12), index % 12, day);
}

/** Primer corte (día ajustado a fin de mes) en la fecha dada o después. */
export function cutOnOrAfter(date: Date, cutDay: number): Date {
  const index = monthIndexOf(date);
  const thisMonth = inMonthIndex(index, cutDay);
  return thisMonth.getTime() >= date.getTime() ? thisMonth : inMonthIndex(index + 1, cutDay);
}

/** Primer día de pago (ajustado a fin de mes) estrictamente posterior a `date`. */
export function dueAfter(date: Date, dueDay: number): Date {
  const index = monthIndexOf(date);
  const thisMonth = inMonthIndex(index, dueDay);
  return thisMonth.getTime() > date.getTime() ? thisMonth : inMonthIndex(index + 1, dueDay);
}

/** Primer corte en la fecha dada o después, con un día de corte o con la regla de la tarjeta (con su historial). */
function cutFrom(date: Date, cut: CutInput): Date {
  return typeof cut === 'number' ? cutOnOrAfter(date, cut) : cut.cutOnOrAfter(date);
}

/**
 * Mes (índice absoluto) del ciclo de facturación al que pertenece una fecha: del día siguiente al corte anterior hasta el
 * corte. Es el mes cuya cuota de manejo cobra ese extracto (`feeDueDate`). Si el corte cambió, un extracto de transición
 * puede no tener cuota propia (su mes ya la tuvo en un extracto anterior, ya cortado): entonces es el mes siguiente,
 * para que una compra nueva nunca agregue una cuota a un extracto que ya cortó.
 */
export function cycleMonthIndex(date: Date, cut: CutInput): number {
  const cycle = cutFrom(date, cut);
  const month = monthIndexOf(cycle);
  return cutFrom(inMonthIndex(month, 1), cut).getTime() === cycle.getTime() ? month : month + 1;
}

/**
 * Vencimiento de la cuota de manejo del mes `monthIndex`: sin corte, el día de pago del mes siguiente; con corte, el primer
 * día de pago posterior al primer corte del mes (si el corte cambió y el mes no tiene corte, el primero después).
 */
export function feeDueDate(monthIndex: number, dueDay: number, cut?: CutInput): Date {
  if (cut === undefined) return inMonthIndex(monthIndex + 1, dueDay);
  return dueAfter(cutFrom(inMonthIndex(monthIndex, 1), cut), dueDay);
}

/** Último corte (día ajustado a fin de mes) estrictamente anterior a `date`. */
export function cutBefore(date: Date, cutDay: number): Date {
  const index = monthIndexOf(date);
  const thisMonth = inMonthIndex(index, cutDay);
  return thisMonth.getTime() < date.getTime() ? thisMonth : inMonthIndex(index - 1, cutDay);
}

/** Próxima fecha de pago: el día de pago (ajustado a fin de mes) de este mes si es hoy o después; si no, el del siguiente. */
export function nextPaymentDate(on: Date, dueDay: number): Date {
  const day = startOfDayUTC(on);
  const thisMonth = dateInMonth(day.getUTCFullYear(), day.getUTCMonth(), dueDay);
  return thisMonth.getTime() >= day.getTime() ? thisMonth : dateInMonth(day.getUTCFullYear(), day.getUTCMonth() + 1, dueDay);
}

/**
 * Regla única de «facturada»: el corte de la fila ya pasó y vence hasta la próxima fecha de pago.
 * La usan las cuotas, la comisión (que se factura con la cuota 1), el adelanto y el resumen.
 */
export function isBilled(row: { cutDate: Date; dueDate: Date }, today: number, until: number): boolean {
  return row.cutDate.getTime() < today && row.dueDate.getTime() <= until;
}
