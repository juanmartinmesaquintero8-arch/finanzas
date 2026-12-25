import { describe, expect, it } from 'vitest';
import { paymentAlertText, type CardPaymentAlert } from './payment-alerts';

const alert = (over: Partial<CardPaymentAlert> = {}): CardPaymentAlert => ({
  cardId: 'c1', cardName: 'Visa Azul', dueDate: '2026-12-18', daysLeft: 3, overdue: false, minimumPayment: '136000', ...over,
});

describe('paymentAlertText', () => {
  it.each([
    [{ daysLeft: 5 }, '2026-12-13', 'vence en 5 días'],
    [{ daysLeft: 2 }, '2026-12-16', 'vence en 2 días'],
    [{ daysLeft: 1 }, '2026-12-17', 'vence mañana'],
    [{ daysLeft: 0 }, '2026-12-18', 'vence hoy'],
    [{ daysLeft: -1, overdue: true }, '2026-12-19', 'venció el 18 dic'],
    [{ daysLeft: -18, overdue: true }, '2027-01-05', 'venció el 18 dic 2026'],
  ])('%j el %s: «%s»', (over, today, text) => {
    expect(paymentAlertText(alert(over), today)).toBe(text);
  });
});
