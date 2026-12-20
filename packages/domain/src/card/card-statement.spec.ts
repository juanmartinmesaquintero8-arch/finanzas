import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardDue, isBilled, maxPayment, nextPaymentDate, purchaseBalances } from './card-due';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { allocatePayment, paymentPreview, extraModeFor } from './payment-allocation';
import { avance, cop, d, nu } from './nu.fixtures';
import { fixedRandom, nextPaymentDay, randomCardScenario, randomPaymentAmount } from './card-scenarios.fixtures';

const amounts = (s: ReturnType<typeof cardStatement>) =>
  [s.installments, s.interest, s.fees, s.commissions, s.advance, s.minimumPayment, s.totalPayment].map((m) => m.amount);
const dueSum = (c: CreditCard, ps: CardPurchase[], pays: CardPayment[], on: Date) =>
  cardDue(c, ps, pays, on).reduce((a, i) => a + i.amount.amount, 0n);
const pay = (c: CreditCard, ps: CardPurchase[], paidOn: string, amount: number): CardPayment[] => {
  const allocations = allocatePayment(cardDue(c, ps, [], d(paidOn)), cop(amount), { purchases: purchaseBalances(c, ps, [], d(paidOn)), dueDay: c.dueDay });
  return [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d(paidOn), fromAccountId: 'a1', total: cop(amount), ...extraModeFor(allocations), allocations, transactionIds: [] })];
};

describe('cardStatement', () => {
  it('Nu 1 dic: fecha límite 18 dic, periodo 29 oct – 28 nov, 125.000 + 20.000 + 5.000 = 150.000; total 1.025.000', () => {
    const s = cardStatement(nu(), [avance({ monthlyRatePpm: 20_000 })], [], d('2026-12-01'));
    expect(s.dueDate).toEqual(d('2026-12-18'));
    expect(s.period).toEqual({ from: d('2026-10-29'), to: d('2026-11-28'), closed: true });
    expect(amounts(s)).toEqual([125_000n, 20_000n, 0n, 5_000n, 0n, 150_000n, 1_025_000n]);
  });

  it('tras 400.000 el 1 dic, el 5 ene: cuotas 125.000, intereses 12.500, adelanto −125.000, mínimo 12.500', () => {
    const av = avance({ monthlyRatePpm: 20_000 });
    const pays = pay(nu(), [av], '2026-12-01', 400_000);
    const s = cardStatement(nu(), [av], pays, d('2027-01-05'));
    expect(s.dueDate).toEqual(d('2027-01-18'));
    expect(s.period).toEqual({ from: d('2026-11-29'), to: d('2026-12-28'), closed: true });
    // Total: capital pendiente (1.000.000 − 375.000) + el interés de la cuota 2.
    expect(amounts(s)).toEqual([125_000n, 12_500n, 0n, 0n, 125_000n, 12_500n, 637_500n]);
  });

  it('como el banco, el 1 feb con dos compras: lo de más bajó las cuotas del avance; cuotas 395.834 sin adelanto = Σ cardDue', () => {
    // 1 dic: 430.000 de lo debido, 425.000 al pago del 18 ene y 175.000 bajan las 6 cuotas que siguen del avance
    // (750.000 → 575.000: 95.834, 95.834, 95.833…). El 1 feb: cuota 3 del avance (95.834) y del televisor (300.000).
    const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: undefined });
    const ps = [avance(), tv];
    const pays = pay(nu(), ps, '2026-12-01', 1_030_000);
    const s = cardStatement(nu(), ps, pays, d('2027-02-01'));
    expect(s.dueDate).toEqual(d('2027-02-18'));
    expect(amounts(s).slice(0, 6)).toEqual([395_834n, 0n, 0n, 0n, 0n, 395_834n]);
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

describe('cardStatement: periodo abierto o cerrado', () => {
  const at = (on: string, o: Parameters<typeof nu>[0] = {}) => cardStatement(nu(o), [avance()], [], d(on));

  it.each([
    ['el día de pago, aún con el extracto anterior', '2026-12-18', '2026-12-18', '2026-11-28', true],
    ['el día siguiente al pago', '2026-12-19', '2027-01-18', '2026-12-28', false],
    ['la víspera del corte', '2026-12-27', '2027-01-18', '2026-12-28', false],
    ['el día del corte', '2026-12-28', '2027-01-18', '2026-12-28', false],
    ['el día después del corte', '2026-12-29', '2027-01-18', '2026-12-28', true],
    ['ya en el año nuevo', '2027-01-01', '2027-01-18', '2026-12-28', true],
  ])('corte 28, %s', (_, on, dueDate, to, closed) => {
    const s = at(on);
    expect(s.dueDate).toEqual(d(dueDate));
    expect(s.period).toMatchObject({ to: d(to), closed });
  });

  it.each([
    ['2026-12-30', false],
    ['2026-12-31', false],
    ['2027-01-01', true],
  ])('corte 31, el cambio de año: %s', (on, closed) => {
    expect(at(on, { cutDay: 31 }).period).toMatchObject({ to: d('2026-12-31'), closed });
  });

  it.each([
    ['2027-02-27', false],
    ['2027-02-28', false],
    ['2027-03-01', true],
  ])('corte 31 en febrero, que cierra el 28: %s', (on, closed) => {
    const s = at(on, { cutDay: 31 });
    expect(s.dueDate).toEqual(d('2027-03-18'));
    expect(s.period).toMatchObject({ to: d('2027-02-28'), closed });
  });

  it('la cuota del 18 ene entra al pago mínimo justo cuando el periodo pasa a cerrado', () => {
    const inherited = [avance({ paidInstallments: 1 })];
    const see = (on: string) => {
      const s = cardStatement(nu(), inherited, [], d(on));
      return [s.period!.closed, s.minimumPayment.amount];
    };
    expect(see('2026-12-28')).toEqual([false, 0n]);
    expect(see('2026-12-29')).toEqual([true, 125_000n]);
  });
});

describe('cardStatement: propiedades (simulación con generador fijo)', () => {
  it('con el periodo abierto, ninguna cuota de la fecha límite está todavía en el pago mínimo', () => {
    const rand = fixedRandom(97531n);
    let waiting = 0;
    for (let scenario = 0; scenario < 100; scenario++) {
      const { card: c, purchases } = randomCardScenario(rand);
      let day = d('2026-02-01');
      for (let step = 0; step < 14; step++) {
        day = nextPaymentDay(rand, day);
        const s = cardStatement(c, purchases, [], day);
        if (!s.period || s.period.closed) continue;
        const onDueDate = (time: Date) => time.getTime() === s.dueDate.getTime();
        expect(cardDue(c, purchases, [], day).filter((i) => i.kind !== 'FEE' && onDueDate(i.dueDate))).toEqual([]);
        if (purchaseBalances(c, purchases, [], day).some((b) => b.advanceRows.some((r) => onDueDate(r.dueDate)))) waiting++;
      }
    }
    expect(waiting).toBeGreaterThan(20);
  }, 60_000);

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
        payments.push(createCardPayment({ id: `x${step}`, cardId: 'c1', seq: step + 1, paidOn: day, fromAccountId: 'a1', total: cop(amount), ...extraModeFor(pv.allocations), allocations: pv.allocations, transactionIds: [] }));
      }
    }
    expect(checks).toBeGreaterThan(300);
    expect(withAdvance).toBeGreaterThan(20);
  }, 60_000);
});
