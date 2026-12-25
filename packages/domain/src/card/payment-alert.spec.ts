import { Money } from '../money/money';
import { cardDue } from './card-due';
import { createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { CreditCard } from './credit-card';
import { PaymentAlert, comparePaymentAlerts, paymentAlert } from './payment-alert';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const cop = (n: number) => Money.of(n, 'COP');

// Paga el 18 y corta el 28. Una compra de 2 cuotas de $100.000: el 18 de diciembre y el 18 de enero.
const card = CreditCard.create({ id: 'c1', name: 'Azul', dueDay: 18, cutDay: 28, paymentAccountId: 'a1', fee: { kind: 'NONE' }, feeStartMonth: '2026-11' });
const purchase = CardPurchase.create({
  id: 'p1',
  cardId: 'c1',
  description: 'Silla',
  amount: cop(200_000),
  installments: 2,
  purchaseDate: d('2026-11-10'),
  firstDueDate: d('2026-12-18'),
  monthlyRatePpm: 0,
  paidInstallments: 0,
});
const on = (day: string, payments: Parameters<typeof cardDue>[2] = []) => paymentAlert(cardDue(card, [purchase], payments, d(day)), d(day));

describe('paymentAlert', () => {
  it.each([
    ['2026-12-12', null],
    ['2026-12-13', 5],
    ['2026-12-17', 1],
    ['2026-12-18', 0],
  ])('el %s: faltan %s días (a 6 días todavía no avisa)', (day, daysLeft) => {
    expect(on(day)).toEqual(daysLeft === null ? null : { dueDate: d('2026-12-18'), daysLeft, overdue: false });
  });

  it('pasada la fecha sigue avisando mientras haya algo vencido, con la fecha más antigua', () => {
    expect(on('2026-12-19')).toEqual({ dueDate: d('2026-12-18'), daysLeft: -1, overdue: true });
    // Ya se facturó la cuota de enero, pero lo urgente sigue siendo lo de diciembre.
    expect(on('2027-01-15')).toEqual({ dueDate: d('2026-12-18'), daysLeft: -28, overdue: true });
  });

  it('pagado, no hay aviso', () => {
    const paid = createCardPayment({
      id: 'x1', cardId: 'c1', seq: 1, paidOn: d('2026-12-14'), fromAccountId: 'a1', total: cop(100_000), transactionIds: [],
      allocations: [{ kind: 'INSTALLMENT', purchaseId: 'p1', number: 1, interest: cop(0), capital: cop(100_000) }],
    });
    expect(on('2026-12-15', [paid])).toBeNull();
    expect(on('2026-12-19', [paid])).toBeNull();
  });

  it('sin nada que pagar no hay aviso, aunque la fecha esté cerca', () => {
    expect(paymentAlert([], d('2026-12-18'))).toBeNull();
  });

  it('con un mínimo de 0 nunca avisa, y lo que está en 0 no presta su fecha', () => {
    const item = (day: string, amount: number, overdue: boolean) => ({ kind: 'FEE', dueDate: d(day), amount: cop(amount), overdue }) as const;
    expect(paymentAlert([item('2026-12-18', 0, false)], d('2026-12-18'))).toBeNull();
    expect(paymentAlert([item('2026-11-18', 0, true)], d('2026-12-18'))).toBeNull();
    expect(paymentAlert([item('2026-11-18', 0, true), item('2026-12-18', 5_000, false)], d('2026-12-17'))).toEqual({ dueDate: d('2026-12-18'), daysLeft: 1, overdue: false });
  });

  it('cuenta días calendario, no horas', () => {
    const late = new Date('2026-12-17T23:59:59Z');
    expect(paymentAlert(cardDue(card, [purchase], [], d('2026-12-17')), late)?.daysLeft).toBe(1);
  });
});

describe('comparePaymentAlerts', () => {
  it('primero lo vencido (lo más antiguo arriba) y después la fecha más próxima', () => {
    const alert = (day: string, overdue: boolean): PaymentAlert => ({ dueDate: d(day), daysLeft: 0, overdue });
    const sorted = [alert('2026-12-20', false), alert('2026-12-16', true), alert('2026-12-18', false), alert('2026-11-16', true)].sort(comparePaymentAlerts);
    expect(sorted.map((a) => a.dueDate.toISOString().slice(0, 10))).toEqual(['2026-11-16', '2026-12-16', '2026-12-18', '2026-12-20']);
  });
});
