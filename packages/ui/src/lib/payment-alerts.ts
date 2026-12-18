import { formatDueDate } from './format';

/** Aviso de Inicio: una tarjeta con algo por pagar cuya fecha está cerca o ya pasó. Las fechas ya vienen calculadas. */
export interface CardPaymentAlert {
  cardId: string;
  cardName: string;
  /** Fecha de lo más antiguo que falta por pagar ('YYYY-MM-DD'). */
  dueDate: string;
  /** Días calendario que faltan; negativo si ya venció. */
  daysLeft: number;
  overdue: boolean;
  /** El mismo «Pago mínimo» de la pantalla de la tarjeta. */
  minimumPayment: string;
}

/** Lo que Inicio dice de los pagos de tarjeta. Una tarjeta que no se pudo revisar se nombra: callar parecería «no debes nada». */
export interface CardPaymentReview {
  /** En orden de urgencia. */
  alerts: CardPaymentAlert[];
  unchecked: { cardId: string; cardName: string }[];
}

/** Lo que sigue al nombre de la tarjeta: «vence en 3 días», «vence mañana», «vence hoy», «venció el 18 dic». */
export function paymentAlertText({ overdue, daysLeft, dueDate }: CardPaymentAlert, today: string): string {
  if (overdue) return `venció el ${formatDueDate(dueDate, today)}`;
  if (daysLeft === 0) return 'vence hoy';
  return daysLeft === 1 ? 'vence mañana' : `vence en ${daysLeft} días`;
}
