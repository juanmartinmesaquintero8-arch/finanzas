import { cardCommitmentsWithPayments, cardDebtWithPayments } from './card-due';
import { billingMonthOf, cardFeesDue } from './card-commitments';
import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { firstDueDateFor } from './installments';
import { cop, d } from './nu.fixtures';
import { paymentPreview } from './payment-allocation';
import { purchaseSchedule } from './purchase-schedule';
import { firstBreakingPayment } from './cut-change';

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Tarjeta con corte 1 (mal escrito: el banco corta el 28), paga el 15, manejo fijo. */
const before = CreditCard.create({
  id: 'c1',
  name: 'Visa Ejemplo',
  dueDay: 15,
  cutDay: 1,
  paymentAccountId: 'a1',
  fee: { kind: 'FIXED_MONTHLY', amount: cop(18_000) },
  feeStartMonth: '2026-09',
});

const purchase = (id: string, amount: number, installments: number, purchaseDate: string): CardPurchase =>
  CardPurchase.create({
    id,
    cardId: 'c1',
    description: `Compra ${id}`,
    amount: cop(amount),
    installments,
    monthlyRatePpm: 21_000,
    purchaseDate: d(purchaseDate),
    firstDueDate: firstDueDateFor(d(purchaseDate), 15, 1),
    paidInstallments: 0,
    dueDayAnchor: 15,
  });

const purchases = [purchase('p1', 1_200_000, 6, '2026-09-05'), purchase('p2', 300_000, 3, '2026-10-20'), purchase('p3', 450_000, 2, '2026-11-20')];

/** Paga con el reparto de la app: lo debido del día más `extra` (plata de más). */
function payments(): CardPayment[] {
  const out: CardPayment[] = [];
  const pay = (on: string, extra: number) => {
    const due = cardStatement(before, purchases, out, d(on)).minimumPayment.add(cop(extra));
    const { allocations } = paymentPreview(before, purchases, out, d(on), due);
    const seq = out.length + 1;
    out.push(createCardPayment({ id: `x${seq}`, cardId: 'c1', seq, paidOn: d(on), fromAccountId: 'a1', total: due, allocations, transactionIds: [] }));
  };
  pay('2026-10-15', 0);
  pay('2026-11-14', 100_000);
  pay('2026-12-15', 0);
  return out;
}

const paid = payments();
const CHANGE = d('2026-12-16');
const after = before.withCutDay(28, CHANGE);
const upTo = (day: string) => paid.filter((p) => p.paidOn.getTime() <= d(day).getTime());

describe('cambiar el corte de 1 a 28 en una tarjeta con pagos', () => {
  it('los extractos de antes del cambio quedan idénticos', () => {
    for (const day of ['2026-10-02', '2026-10-15', '2026-11-02', '2026-11-14', '2026-12-02', '2026-12-10', '2026-12-15']) {
      expect(cardStatement(after, purchases, upTo(day), d(day))).toEqual(cardStatement(before, purchases, upTo(day), d(day)));
    }
  });

  it('la deuda y el interés de cada cuota ya cortada no cambian', () => {
    expect(cardDebtWithPayments([after], purchases, paid)).toEqual(cardDebtWithPayments([before], purchases, paid));
    for (const p of purchases) {
      const old = purchaseSchedule(p, paid, before.cuts, CHANGE, 15);
      const now = purchaseSchedule(p, paid, after.cuts, CHANGE, 15);
      const cut = old.filter((row) => row.cutDate.getTime() < CHANGE.getTime());
      expect(cut.length).toBeGreaterThan(0);
      expect(now.slice(0, cut.length).map((r) => [iso(r.cutDate), r.interestDue, r.capitalDue])).toEqual(cut.map((r) => [iso(r.cutDate), r.interestDue, r.capitalDue]));
    }
  });

  it('el extracto que sigue va del 2 al 28 de diciembre, y desde el siguiente del 29 al 28', () => {
    const next = cardStatement(after, purchases, paid, CHANGE);
    expect(iso(next.dueDate)).toBe('2027-01-15');
    expect(next.period && [iso(next.period.from), iso(next.period.to), next.period.closed]).toEqual(['2026-12-02', '2026-12-28', false]);
    const closed = cardStatement(after, purchases, paid, d('2026-12-29'));
    expect(closed.period?.closed).toBe(true);
    const following = cardStatement(after, purchases, paid, d('2027-01-16'));
    expect(following.period && [iso(following.period.from), iso(following.period.to)]).toEqual(['2026-12-29', '2027-01-28']);
    const third = cardStatement(after, purchases, paid, d('2027-02-16'));
    expect(third.period && [iso(third.period.from), iso(third.period.to)]).toEqual(['2027-01-29', '2027-02-28']);
  });

  it('las cuotas de manejo ya facturadas no se mueven y cada mes tiene una sola', () => {
    const range = [d('2026-09-01'), d('2027-06-30')] as const;
    const old = cardFeesDue(before, purchases, ...range);
    const now = cardFeesDue(after, purchases, ...range);
    const billed = (fees: typeof old) => fees.filter((f) => f.dueDate.getTime() <= d('2026-12-15').getTime()).map((f) => [f.month, iso(f.dueDate)]);
    expect(billed(now)).toEqual(billed(old));
    expect(new Set(now.map((f) => f.month)).size).toBe(now.length);
    expect(now.find((f) => f.month === '2027-01')?.dueDate).toEqual(d('2027-02-15'));
  });

  it('el ciclo de una fecha sale de los cortes de cada momento', () => {
    expect(billingMonthOf(d('2026-11-20'), after.cuts)).toBe('2026-12');
    // El extracto de transición (2 dic–28 dic) no tiene cuota propia: lo que entra en él cuenta para enero.
    expect(billingMonthOf(d('2026-12-20'), after.cuts)).toBe('2027-01');
    expect(billingMonthOf(d('2026-12-29'), after.cuts)).toBe('2027-01');
  });

  it('las proyecciones se pueden calcular con todos los pagos', () => {
    expect(() => cardCommitmentsWithPayments([after], purchases, paid, CHANGE, d('2027-12-31'))).not.toThrow();
  });
});

describe('firstBreakingPayment: el pago que habría que deshacer', () => {
  it('null si la tarjeta se puede calcular con todos los pagos', () => {
    expect(firstBreakingPayment(after, purchases, paid, CHANGE)).toBeNull();
    expect(firstBreakingPayment(before, purchases, [], CHANGE)).toBeNull();
  });

  it('el primer pago con el que ya no cuadra: pagó un interés que con el corte nuevo aún no existía', () => {
    // El 2 de enero se paga la cuota del 15 (cortada el 1); si el corte 10 rigiera desde el 20 de diciembre, esa cuota
    // cortaría el 10 de enero con menos capital debido: el interés pagado supera el de la cuota.
    const more = [...paid];
    const on = d('2027-01-02');
    const due = cardStatement(before, purchases, more, on).minimumPayment;
    const { allocations } = paymentPreview(before, purchases, more, on, due);
    more.push(createCardPayment({ id: 'x4', cardId: 'c1', seq: 4, paidOn: on, fromAccountId: 'a1', total: due, allocations, transactionIds: [] }));
    const late = before.withCutDay(10, d('2026-12-20'));
    expect(() => cardDebtWithPayments([late], purchases, more)).toThrow();
    expect(firstBreakingPayment(late, purchases, more, on)?.id).toBe('x4');
  });
});
