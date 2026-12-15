import { Money } from '../money/money';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardSnapshot } from './card-due';
import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { paymentPreview } from './payment-allocation';
import { purchaseSchedule } from './purchase-schedule';
import { StatementAdjustment } from './statement-adjustment';

/*
 * Extracto inventado con la forma de uno real: corte el 28 de noviembre, fecha límite el 18 de diciembre.
 * - Manejo mensual: $23.900.
 * - Avance A: $1.200.000 a 12 cuotas. En noviembre se pagó la cuota 4 y $140.000 de más: la cuota 5 quedó cubierta
 *   y el banco solo cobra sus intereses ($14.537); el saldo de $660.000 se reparte en 7 cuotas iguales.
 * - Avance B: $300.000 a 3 cuotas con comisión de $6.200; el banco cobra $100.000 de capital y $3.850 de intereses.
 * - Compra C a 1 cuota sin intereses: $85.400.
 * Pago mínimo del extracto: $233.887. Pago total: $1.093.887.
 */
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const cop = (n: number) => Money.of(n, 'COP');
const ON = d('2026-12-02');

const card = CreditCard.create({
  id: 'c1',
  name: 'Visa Prueba',
  dueDay: 18,
  cutDay: 28,
  paymentAccountId: 'a1',
  fee: { kind: 'FIXED_MONTHLY', amount: cop(23_900) },
  feeStartMonth: '2026-11',
});

const base = { cardId: 'c1', paidInstallments: 0, dueDayAnchor: 18 };
const advanceA = CardPurchase.create({
  ...base,
  id: 'pa',
  description: 'Avance A',
  amount: cop(1_200_000),
  installments: 12,
  monthlyRatePpm: 20_000,
  purchaseDate: d('2026-07-05'),
  firstDueDate: d('2026-08-18'),
});
const advanceB = CardPurchase.create({
  ...base,
  id: 'pb',
  description: 'Avance B',
  amount: cop(300_000),
  installments: 3,
  monthlyRatePpm: 20_000,
  commission: cop(6_200),
  purchaseDate: d('2026-11-10'),
  firstDueDate: d('2026-12-18'),
});
const purchaseC = CardPurchase.create({
  ...base,
  id: 'pc',
  description: 'Compra C',
  amount: cop(85_400),
  installments: 1,
  monthlyRatePpm: 0,
  purchaseDate: d('2026-11-20'),
  firstDueDate: d('2026-12-18'),
});

/** Los pagos del avance A, repartidos por la app el día en que se hicieron (cuando solo existía esa compra). */
function paymentsOfA(): CardPayment[] {
  const payments: CardPayment[] = [];
  const days = ['2026-08-18', '2026-09-18', '2026-10-18', '2026-11-18'];
  days.forEach((day, i) => {
    const on = d(day);
    const minimum = cardStatement(card, [advanceA], payments, on).minimumPayment;
    const amount = i === 3 ? minimum.add(cop(140_000)) : minimum;
    const { allocations, extraMode } = paymentPreview(card, [advanceA], payments, on, amount);
    payments.push(createCardPayment({ id: `x${i + 1}`, cardId: 'c1', seq: i + 1, paidOn: on, fromAccountId: 'a1', total: amount, extraMode, allocations, transactionIds: [] }));
  });
  return payments;
}

const fromStatement = (o: Pick<StatementAdjustment, 'capital' | 'interest' | 'balance' | 'remaining'>): StatementAdjustment => ({
  madeOn: ON,
  afterSeq: 4,
  dueDate: d('2026-12-18'),
  nextDueDate: d('2027-01-18'),
  ...o,
});

describe('cuadrar con un extracto inventado', () => {
  const payments = paymentsOfA();
  const before = [advanceA, advanceB, purchaseC];
  const after = [
    advanceA.adjust(fromStatement({ capital: cop(0), interest: cop(14_537), balance: cop(660_000), remaining: 7 })),
    advanceB.adjust(fromStatement({ capital: cop(100_000), interest: cop(3_850), balance: cop(200_000), remaining: 2 })),
    purchaseC,
  ];

  it('sin cuadrar, la app no da el pago mínimo del banco', () => {
    expect(cardStatement(card, before, payments, ON).minimumPayment.amount).not.toBe(233_887n);
  });

  it('después de cuadrar, el pago mínimo y el pago total son los del extracto, al peso', () => {
    const statement = cardStatement(card, after, payments, ON);
    expect(statement.minimumPayment.amount).toBe(233_887n);
    expect(statement.totalPayment.amount).toBe(1_093_887n);
    expect({
      fees: statement.fees.amount,
      interest: statement.interest.amount,
      commissions: statement.commissions.amount,
      installments: statement.installments.amount,
      advance: statement.advance.amount,
    }).toEqual({ fees: 23_900n, interest: 18_387n, commissions: 6_200n, installments: 185_400n, advance: 0n });
    expect(cardDebtWithPayments([card], after, payments).amount).toBe(1_045_400n);
  });

  it('el saldo del avance A queda en 7 cuotas iguales, con el residuo en la primera', () => {
    const schedule = purchaseSchedule(after[0], payments, card.cutDay, ON, card.dueDay);
    expect(schedule.map((r) => r.capitalDue.amount)).toEqual([0n, 94_290n, 94_285n, 94_285n, 94_285n, 94_285n, 94_285n, 94_285n]);
    expect(schedule[0].interestDue.amount).toBe(14_537n);
  });

  it('pagar el mínimo el día límite no deja nada vencido y el mes siguiente cobra la primera cuota nueva', () => {
    const due = d('2026-12-18');
    const minimum = cardStatement(card, after, payments, due).minimumPayment;
    const { allocations, extraMode } = paymentPreview(card, after, payments, due, minimum);
    const paid = [...payments, createCardPayment({ id: 'x5', cardId: 'c1', seq: 5, paidOn: due, fromAccountId: 'a1', total: minimum, extraMode, allocations, transactionIds: [] })];
    const nextDay = d('2026-12-19');
    expect(cardSnapshot(card, after, paid, nextDay).due.filter((i) => i.overdue)).toEqual([]);
    const january = cardSnapshot(card, after, paid, d('2026-12-30')).due.filter((i) => i.purchaseId === 'pa');
    expect(january.map((i) => [i.kind, i.number, i.amount.amount])).toEqual([
      ['INTEREST', 2, 13_200n],
      ['CAPITAL', 2, 94_290n],
    ]);
  });

  it('quitar los ajustes devuelve exactamente las mismas cifras de antes', () => {
    const removed = after.map((p) => (p.adjustment ? p.withoutAdjustment() : p));
    const from = ON;
    const to = d('2027-12-31');
    expect(cardStatement(card, removed, payments, ON)).toEqual(cardStatement(card, before, payments, ON));
    expect(cardDebtWithPayments([card], removed, payments)).toEqual(cardDebtWithPayments([card], before, payments));
    expect(cardCommitmentsWithPayments([card], removed, payments, from, to)).toEqual(cardCommitmentsWithPayments([card], before, payments, from, to));
    removed.forEach((p, i) => {
      expect(purchaseSchedule(p, payments, card.cutDay, ON, card.dueDay)).toEqual(purchaseSchedule(before[i], payments, card.cutDay, ON, card.dueDay));
    });
  });
});
