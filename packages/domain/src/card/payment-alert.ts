import { daysBetween } from '../shared/date';
import type { DueItem } from './card-due';

/** Desde cuántos días antes de la fecha de pago se avisa. */
export const PAYMENT_ALERT_DAYS = 5;

/** Lo que hay que saber para no pasarse de la fecha de pago de una tarjeta. */
export interface PaymentAlert {
  /** Fecha de lo más antiguo que falta por pagar. */
  dueDate: Date;
  /** Días calendario que faltan; negativo si ya venció. */
  daysLeft: number;
  overdue: boolean;
}

/**
 * Aviso de pago de una tarjeta al día `on`, o null si no hace falta: nada por pagar, o la fecha está a más de
 * `PAYMENT_ALERT_DAYS` días. `due` es lo debido ese mismo día (`cardDue`), que ya viene en orden de fecha.
 */
export function paymentAlert(due: readonly DueItem[], on: Date): PaymentAlert | null {
  // Un mínimo de 0 nunca avisa: solo cuenta lo que de verdad falta por pagar.
  const oldest = due.find((item) => item.amount.isPositive());
  if (!oldest) return null;
  const daysLeft = daysBetween(on, oldest.dueDate);
  if (daysLeft > PAYMENT_ALERT_DAYS) return null;
  return { dueDate: oldest.dueDate, daysLeft, overdue: oldest.overdue };
}

/** Primero lo vencido; después, la fecha más próxima. */
export function comparePaymentAlerts(a: PaymentAlert, b: PaymentAlert): number {
  return Number(b.overdue) - Number(a.overdue) || a.dueDate.getTime() - b.dueDate.getTime();
}
