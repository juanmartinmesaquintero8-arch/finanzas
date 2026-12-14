import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardDue, isBilled, maxPayment, nextPaymentDate, purchaseBalances } from './card-due';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { allocatePayment, paymentPreview } from './payment-allocation';
import { avance, cop, d, nu } from './nu.fixtures';
import { fixedRandom, nextPaymentDay, randomCardScenario, randomPaymentAmount } from './card-scenarios.fixtures';

const amounts = (s: ReturnType<typeof cardStatement>) =>
  [s.installments, s.interest, s.fees, s.commissions, s.advance, s.minimumPayment, s.totalPayment].map((m) => m.amount);
const dueSum = (c: CreditCard, ps: CardPurchase[], pays: CardPayment[], on: Date) =>
  cardDue(c, ps, pays, on).reduce((a, i) => a + i.amount.amount, 0n);
const pay = (c: CreditCard, ps: CardPurchase[], paidOn: string, amount: number): CardPayment[] => [
  createCardPayment({
    id: 'x',
    cardId: 'c1',
    seq: 1,
    paidOn: d(paidOn),
    fromAccountId: 'a1',
    total: cop(amount),
    allocations: allocatePayment(cardDue(c, ps, [], d(paidOn)), cop(amount), { purchases: purchaseBalances(c, ps, [], d(paidOn)) }),
    transactionIds: [],
  }),
];

describe('cardStatement', () => {
  it('Nu 1 dic: fecha límite 18 dic, periodo 29 oct – 28 nov, 125.000 + 20.000 + 5.000 = 150.000; total 1.025.000', () => {
    const s = cardStatement(nu(), [avance({ monthlyRatePpm: 20_000 })], [], d('2026-12-01'));
    expect(s.dueDate).toEqual(d('2026-12-18'));
    expect(s.period).toEqual({ from: d('2026-10-29'), to: d('2026-11-28') });
    expect(amounts(s)).toEqual([125_000n, 20_000n, 0n, 5_000n, 0n, 150_000n, 1_025_000n]);
  });

  it('tras 400.000 el 1 dic, el 5 ene: cuotas 125.000, intereses 12.500, adelanto −125.000, mínimo 12.500', () => {
    const av = avance({ monthlyRatePpm: 20_000 });
    const pays = pay(nu(), [av], '2026-12-01', 400_000);
    const s = cardStatement(nu(), [av], pays, d('2027-01-05'));
    expect(s.dueDate).toEqual(d('2027-01-18'));
    expect(s.period).toEqual({ from: d('2026-11-29'), to: d('2026-12-28') });
    // Total: capital pendiente (1.000.000 − 375.000) + el interés de la cuota 2.
    expect(amounts(s)).toEqual([125_000n, 12_500n, 0n, 0n, 125_000n, 12_500n, 637_500n]);
  });

  it('REVIEW 1: el 1 feb con dos compras: cuotas 425.000, adelanto 175.000, mínimo 250.000 = Σ cardDue', () => {
    const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: undefined });
    const ps = [avance(), tv];
    const pays = pay(nu(), ps, '2026-12-01', 1_030_000);
    const s = cardStatement(nu(), ps, pays, d('2027-02-01'));
    expect(s.dueDate).toEqual(d('2027-02-18'));
    expect(amounts(s).slice(0, 6)).toEqual([425_000n, 0n, 0n, 0n, 175_000n, 250_000n]);
    expect(s.minimumPayment.amount).toBe(dueSum(nu(), ps, pays, d('2027-02-01')));
    expect(s.totalPayment.amount).toBe(maxPayment(nu(), ps, pays, d('2027-02-01')).amount);
  });

  it('sin corte: period null', () => expect(cardStatement(nu({ cutDay: undefined }), [avance()], [], d('2026-11-20')).period).toBeNull());

  it('sin corte: compra 3 nov, adelanto el 4 nov; el 20 nov el resumen muestra el adelanto aplicado', () => {
    const c = nu({ cutDay: undefined });
    const pays = pay(c, [avance()], '2026-11-04', 130_000);
    expect(paymentPreview(c, [avance()], [], d('2026-11-04'), cop(130_000)).purchases[0]!.advanceDueDates).toEqual([d('2026-12-18')]);
    const s = cardStatement(c, [avance()], pays, d('2026-11-20'));
    expect(s.dueDate).toEqual(d('2026-12-18'));
    expect(amounts(s)).toEqual([125_000n, 0n, 0n, 0n, 125_000n, 0n, 875_000n]);
  });

  it('manejo: la cuota de manejo del periodo sale en su línea', () => {
    const c = nu({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) }, feeStartMonth: '2026-11' });
    const s = cardStatement(c, [avance()], [], d('2026-12-01'));
    // Manejo de noviembre (corte 28 nov), vence el 18 dic.
    expect(amounts(s).slice(0, 6)).toEqual([125_000n, 0n, 26_000n, 5_000n, 0n, 156_000n]);
  });
});

describe('cardStatement: propiedades (simulación con generador fijo)', () => {
  it('el adelanto es el capital que pagos anteriores pusieron en las cuotas del periodo; 0 ≤ adelanto ≤ cuotas; total ≥ mínimo', () => {
    const rand = fixedRandom(24681357n);
    let checks = 0;
    let withAdvance = 0;
    for (let scenario = 0; scenario < 100; scenario++) {
      const { card: c, purchases } = randomCardScenario(rand);
      const payments: CardPayment[] = [];
      // Capital de adelanto según el desglose de cada pago anterior: cuota (compra:número) → capital.
      const advanced = new Map<string, bigint>();
      let day = d('2026-02-01');
      for (let step = 0; step < 14; step++) {
        day = nextPaymentDay(rand, day);
        const s = cardStatement(c, purchases, payments, day);
        const today = day.getTime();
        const until = nextPaymentDate(day, c.dueDay).getTime();
        let expected = 0n;
        for (const b of purchaseBalances(c, purchases, payments, day)) {
          for (const row of b.schedule) {
            if (isBilled(row, today, until) && row.dueDate.getTime() >= today) expected += advanced.get(`${b.purchase.id}:${row.number}`) ?? 0n;
          }
        }
        expect(s.advance.amount).toBe(expected);
        expect(s.advance.amount >= 0n && s.advance.amount <= s.installments.amount).toBe(true);
        expect(s.totalPayment.amount >= s.minimumPayment.amount).toBe(true);
        expect(s.minimumPayment.amount).toBe(dueSum(c, purchases, payments, day));
        checks++;
        if (s.advance.isPositive()) withAdvance++;

        const max = s.totalPayment.amount;
        if (max === 0n) break;
        const amount = randomPaymentAmount(rand, s.minimumPayment.amount, max);
        const pv = paymentPreview(c, purchases, payments, day, cop(amount));
        const due = new Set(cardDue(c, purchases, payments, day).filter((i) => i.kind === 'CAPITAL').map((i) => `${i.purchaseId}:${i.number}`));
        for (const a of pv.allocations) {
          if (a.kind !== 'INSTALLMENT' || !a.capital.isPositive()) continue;
          const key = `${a.purchaseId}:${a.number}`;
          if (!due.has(key)) advanced.set(key, (advanced.get(key) ?? 0n) + a.capital.amount);
        }
        payments.push(createCardPayment({ id: `x${step}`, cardId: 'c1', seq: step + 1, paidOn: day, fromAccountId: 'a1', total: cop(amount), allocations: pv.allocations, transactionIds: [] }));
      }
    }
    expect(checks).toBeGreaterThan(300);
    expect(withAdvance).toBeGreaterThan(20);
  });
});
