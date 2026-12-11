import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { Allocation, allocationAmount, CardPayment, createCardPayment, ExtraMode } from './card-payment';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardDue, maxPayment, purchaseBalances } from './card-due';
import { CreditCard, CreditCardProps } from './credit-card';
import { firstDueDateFor } from './installments';
import { allocatePayment, paymentPreview } from './payment-allocation';
import { computeSchedule } from './purchase-schedule';
import { avance, nu } from './nu.fixtures';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const cop = (n: bigint | number) => Money.of(n, 'COP');
const card = (o: Partial<CreditCardProps> = {}) =>
  CreditCard.create({ id: 'c1', name: 'Visa', dueDay: 15, paymentAccountId: 'a1', fee: { kind: 'NONE' }, feeStartMonth: '2026-01', ...o });
const make = (o: Partial<Omit<CardPurchaseProps, 'amount'>> & { amount?: bigint | number } = {}) => {
  const { amount = 1_200_000, ...rest } = o;
  return CardPurchase.create({
    id: 'p1',
    cardId: 'c1',
    description: 'Compra',
    amount: Money.of(amount, 'COP'),
    installments: 12,
    purchaseDate: d('2026-01-10'),
    firstDueDate: d('2026-02-15'),
    monthlyRatePpm: 20_000,
    paidInstallments: 0,
    ...rest,
  });
};
type Flat = [string, string, number | null, bigint, bigint?];
const flat = (xs: readonly Allocation[]): Flat[] =>
  xs.map((a) =>
    a.kind === 'INSTALLMENT'
      ? ['INSTALLMENT', a.purchaseId, a.number, a.interest.amount, a.capital.amount]
      : a.kind === 'EXTRA'
        ? ['EXTRA', a.purchaseId, null, a.capital.amount]
        : a.kind === 'COMMISSION'
          ? ['COMMISSION', a.purchaseId, null, a.amount.amount]
          : ['FEE', a.month, null, a.amount.amount],
  );
const allocate = (c: CreditCard, ps: CardPurchase[], pays: CardPayment[], on: Date, amount: bigint | number) =>
  allocatePayment(cardDue(c, ps, pays, on), cop(amount), { purchases: purchaseBalances(c, ps, pays, on) });
const inst = (number: number, interest: number, capital: number, purchaseId = 'p1'): Allocation => ({
  kind: 'INSTALLMENT',
  purchaseId,
  number,
  interest: cop(interest),
  capital: cop(capital),
});
const sumOf = (xs: readonly Allocation[]): bigint => xs.reduce((a, x) => a + allocationAmount(x).amount, 0n);

// Tarjeta con manejo de 26.000. p1: 1.200.000 a 12 cuotas al 2 %. p2: 600.000 a 6 cuotas al 3 %, comprada después.
const feeCard = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
const p1 = make();
const p2 = make({ id: 'p2', amount: 600_000, installments: 6, monthlyRatePpm: 30_000, purchaseDate: d('2026-01-12') });
const on = d('2026-03-01');
// Al 1 de marzo, sin pagos: vencido el 15 feb y del periodo el 15 mar.
// Vencido: manejo 26.000; interés 24.000 y 18.000; capital 100.000 y 100.000. Periodo: lo mismo (interés 22.000 y 15.000).
const dueTotal = 26_000 + 24_000 + 18_000 + 100_000 + 100_000 + 26_000 + 22_000 + 15_000 + 100_000 + 100_000;

describe('allocatePayment: orden', () => {
  it('lo vencido primero; en la misma fecha manejo, interés, capital; la compra más antigua primero', () => {
    expect(flat(allocate(feeCard, [p2, p1], [], on, 100_000))).toEqual([
      ['FEE', '2026-01', null, 26_000n],
      ['INSTALLMENT', 'p1', 1, 24_000n, 32_000n],
      ['INSTALLMENT', 'p2', 1, 18_000n, 0n],
    ]);
  });

  it('cubre todo lo vencido antes de lo del periodo', () => {
    const vencido = 26_000 + 24_000 + 18_000 + 100_000 + 100_000;
    expect(flat(allocate(feeCard, [p1, p2], [], on, vencido + 30_000))).toEqual([
      ['FEE', '2026-01', null, 26_000n],
      ['INSTALLMENT', 'p1', 1, 24_000n, 100_000n],
      ['INSTALLMENT', 'p2', 1, 18_000n, 100_000n],
      ['FEE', '2026-02', null, 26_000n],
      ['INSTALLMENT', 'p1', 2, 4_000n, 0n],
    ]);
  });

  it('en empate de fecha de compra decide el id', () => {
    const a = make({ id: 'b', amount: 100_000, installments: 1 });
    const b = make({ id: 'a', amount: 100_000, installments: 1 });
    expect(flat(allocate(card(), [a, b], [], d('2026-02-01'), 3_000))).toEqual([
      ['INSTALLMENT', 'a', 1, 2_000n, 0n],
      ['INSTALLMENT', 'b', 1, 1_000n, 0n],
    ]);
  });

  it('tasa 0: la cuota es solo capital', () => {
    const zero = make({ id: 'z', monthlyRatePpm: 0, amount: 300, installments: 3 });
    expect(flat(allocate(card(), [zero], [], d('2026-02-01'), 50))).toEqual([['INSTALLMENT', 'z', 1, 0n, 50n]]);
  });
});

describe('allocatePayment: comisión y adelanto (sin plata de más EXTRA)', () => {
  it('misma fecha: manejo, comisión, interés, capital', () => {
    const c = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
    expect(flat(allocate(c, [make({ commission: cop(5_000) })], [], d('2026-02-01'), 40_000))).toEqual([
      ['FEE', '2026-01', null, 26_000n], ['COMMISSION', 'p1', null, 5_000n], ['INSTALLMENT', 'p1', 1, 9_000n, 0n]]);
  });

  it('antes del corte: primero las comisiones no facturadas (la compra más antigua) y luego el adelanto', () => {
    const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: cop(2_000) });
    expect(flat(allocate(nu(), [avance(), tv], [], d('2026-11-10'), 10_000))).toEqual([
      ['COMMISSION', 'av', null, 5_000n], ['COMMISSION', 'tv', null, 2_000n], ['INSTALLMENT', 'av', 1, 0n, 3_000n]]);
  });

  it('REVIEW 1: la plata de más pasa del mes siguiente al otro, sin cambiar fechas ni número de cuotas', () => {
    const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: undefined });
    const allocations = allocate(nu(), [avance(), tv], [], d('2026-12-01'), 1_030_000);
    expect(flat(allocations)).toEqual([
      ['COMMISSION', 'av', null, 5_000n], ['INSTALLMENT', 'av', 1, 0n, 125_000n], ['INSTALLMENT', 'tv', 1, 0n, 300_000n],
      ['INSTALLMENT', 'av', 2, 0n, 125_000n], ['INSTALLMENT', 'tv', 2, 0n, 300_000n],
      ['INSTALLMENT', 'av', 3, 0n, 125_000n], ['INSTALLMENT', 'tv', 3, 0n, 50_000n]]);
    const pays = [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(1_030_000), allocations, transactionIds: [] })];
    expect(computeSchedule(avance(), pays, 28).map((r) => r.dueDate)).toEqual(computeSchedule(avance(), [], 28).map((r) => r.dueDate));
    expect(computeSchedule(tv, pays, 28)).toHaveLength(3);
    expect(cardDue(nu(), [avance(), tv], pays, d('2027-01-05'))).toEqual([]);
    expect(cardDue(nu(), [avance(), tv], pays, d('2027-02-01')).reduce((a, i) => a + i.amount.amount, 0n)).toBe(250_000n);
  });

  it('el adelanto baja el interés del corte siguiente (2 % MV: 17.500 → 12.500)', () => {
    const av = avance({ monthlyRatePpm: 20_000 });
    const al = (amount: number) => [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(amount),
      allocations: allocate(nu(), [av], [], d('2026-12-01'), amount), transactionIds: [] })];
    expect(computeSchedule(av, al(150_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(17_500n);
    expect(computeSchedule(av, al(400_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(12_500n);
  });

  it('REVIEW 3: pagos viejos EXTRA SHORTEN/LOWER se leen igual y un pago nuevo encima solo adelanta', () => {
    const old = (mode: ExtraMode) => createCardPayment({ id: 'old', cardId: 'c1', seq: 1, paidOn: d('2026-02-15'), fromAccountId: 'a1', total: cop(424_000), extraMode: mode,
      allocations: [inst(1, 24_000, 100_000), { kind: 'EXTRA', purchaseId: 'p1', capital: cop(300_000) }], transactionIds: [] });
    expect(computeSchedule(p1, [old('SHORTEN')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, ...Array(8).fill(100_000n)]);
    expect(computeSchedule(p1, [old('LOWER')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, 72_728n, 72_728n, 72_728n, ...Array(8).fill(72_727n)]);
    const next = allocate(card(), [p1], [old('SHORTEN')], d('2026-03-01'), 316_000);   // 16.000 + 100.000 de la 2 y 200.000 de adelanto
    expect(flat(next)).toEqual([['INSTALLMENT', 'p1', 2, 16_000n, 100_000n], ['INSTALLMENT', 'p1', 3, 0n, 100_000n], ['INSTALLMENT', 'p1', 4, 0n, 100_000n]]);
    const both = [old('SHORTEN'), createCardPayment({ id: 'n', cardId: 'c1', seq: 2, paidOn: d('2026-03-01'), fromAccountId: 'a1', total: cop(316_000), allocations: next, transactionIds: [] })];
    expect(computeSchedule(p1, both).map((r) => [r.number, r.dueDate, r.capitalDue.amount])).toEqual(computeSchedule(p1, [old('SHORTEN')]).map((r) => [r.number, r.dueDate, r.capitalDue.amount]));
  });

  it('nunca produce EXTRA: la plata de más va a las cuotas fuera de lo debido, por fecha', () => {
    // Capital fuera de lo debido el 1 mar: p1 cuotas 3..12 (1.000.000) y p2 cuotas 3..6 (400.000).
    const out = allocate(feeCard, [p1, p2], [], on, dueTotal + 450_000);
    expect(out.some((a) => a.kind === 'EXTRA')).toBe(false);
    expect(flat(out).slice(-5)).toEqual([
      ['INSTALLMENT', 'p1', 3, 0n, 100_000n], ['INSTALLMENT', 'p2', 3, 0n, 100_000n],
      ['INSTALLMENT', 'p1', 4, 0n, 100_000n], ['INSTALLMENT', 'p2', 4, 0n, 100_000n],
      ['INSTALLMENT', 'p1', 5, 0n, 50_000n]]);
  });
});

describe('purchaseBalances: filas para adelantar', () => {
  it('advanceRows son las filas fuera de lo debido con capital; su capital suma extraCapacity', () => {
    const [b1, b2] = purchaseBalances(feeCard, [p1, p2], [], on);
    expect(b1!.advanceRows.map((r) => r.number)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(b2!.advanceRows.map((r) => r.number)).toEqual([3, 4, 5, 6]);
    for (const b of [b1!, b2!]) {
      expect(b.advanceRows.reduce((a, r) => a + r.capitalDue.amount - r.capitalPaid.amount, 0n)).toBe(b.extraCapacity.amount);
    }
  });
});

describe('allocatePayment: límites', () => {
  it('pagar 0 o menos se rechaza', () => {
    expect(() => allocate(feeCard, [p1], [], on, 0)).toThrow('El pago debe ser mayor que cero.');
    expect(() => allocate(feeCard, [p1], [], on, -5)).toThrow('El pago debe ser mayor que cero.');
  });
  it('pagar exactamente lo debido no deja plata de más', () => {
    const out = allocate(feeCard, [p1, p2], [], on, dueTotal);
    expect(out.some((a) => a.kind === 'EXTRA')).toBe(false);
    expect(sumOf(out)).toBe(BigInt(dueTotal));
  });
  it('pagar el máximo se acepta y uno más se rechaza con el máximo', () => {
    const max = maxPayment(feeCard, [p1, p2], [], on).amount;
    expect(max).toBe(BigInt(dueTotal) + 1_400_000n);
    expect(() => allocate(feeCard, [p1, p2], [], on, max)).not.toThrow();
    expect(() => allocate(feeCard, [p1, p2], [], on, max + 1n)).toThrow('El máximo que puedes pagar es $1.931.000.');
  });
  it('pagar el máximo deja la tarjeta sin deuda', () => {
    const max = maxPayment(feeCard, [p1, p2], [], on);
    const allocations = allocate(feeCard, [p1, p2], [], on, max.amount);
    const payment = createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: on, fromAccountId: 'a1', total: max, allocations, transactionIds: [] });
    expect(cardDebtWithPayments([feeCard], [p1, p2], [payment]).amount).toBe(0n);
    expect(cardDue(feeCard, [p1, p2], [payment], on)).toEqual([]);
    expect(maxPayment(feeCard, [p1, p2], [payment], on).amount).toBe(0n);
  });
  it('montos mayores que Number.MAX_SAFE_INTEGER', () => {
    const big = make({ amount: 10n ** 20n + 7n, installments: 72 });
    const max = maxPayment(card(), [big], [], d('2026-02-01')).amount;
    const out = allocate(card(), [big], [], d('2026-02-01'), max);
    expect(sumOf(out)).toBe(max);
  });
});

describe('paymentPreview', () => {
  type Preview = ReturnType<typeof paymentPreview>;
  /** Manejo + Σ (comisión + interés + capital + adelanto) de cada compra: siempre el valor pagado. */
  const shown = (pv: Preview): bigint =>
    pv.fees.reduce((a, f) => a + f.amount.amount, 0n) +
    pv.purchases.reduce((a, p) => a + p.commission.amount + p.interest.amount + p.capital.amount + p.advanceCapital.amount, 0n);
  const payWith = (c: CreditCard, ps: CardPurchase[], paidOn: string, amount: number): CardPayment[] => [
    createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d(paidOn), fromAccountId: 'a1', total: cop(amount),
      allocations: allocate(c, ps, [], d(paidOn), amount), transactionIds: [] })];

  it('380.000 el 1 dic: 5.000 de comisión, 125.000 de capital y 250.000 de adelanto del 18 ene y 18 feb', () => {
    const pv = paymentPreview(nu(), [avance()], [], d('2026-12-01'), cop(380_000));
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(0), capital: cop(125_000), advanceCapital: cop(250_000) }]);
    expect(pv.advance.amount).toBe(250_000n);
    expect(pv.advanceDueDates).toEqual([d('2027-01-18'), d('2027-02-18')]);
    expect(shown(pv)).toBe(380_000n);
  });

  it('sin plata de más no hay adelanto; el manejo va aparte', () => {
    const pv = paymentPreview(feeCard, [p1, p2], [], on, cop(100_000));
    expect(pv.advance.amount).toBe(0n);
    expect(pv.advanceDueDates).toEqual([]);
    expect(pv.fees.map((f) => [f.month, f.amount.amount])).toEqual([['2026-01', 26_000n]]);
    expect(pv.purchases.map((p) => [p.purchaseId, p.commission.amount, p.interest.amount, p.capital.amount, p.advanceCapital.amount])).toEqual([
      ['p1', 0n, 24_000n, 32_000n, 0n],
      ['p2', 0n, 18_000n, 0n, 0n],
    ]);
    expect(shown(pv)).toBe(100_000n);
  });

  it('avance con comisión aún no facturada: la comisión sale en su línea y todo suma el pago', () => {
    const pv = paymentPreview(nu(), [avance()], [], d('2026-11-10'), cop(5_000 + 40_000));
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(0), capital: cop(0), advanceCapital: cop(40_000) }]);
    expect(pv.advanceDueDates).toEqual([d('2026-12-18')]);
    expect(shown(pv)).toBe(45_000n);
  });

  it('una cuota facturada con su capital ya adelantado: su interés va a intereses, sin fecha de adelanto en cero', () => {
    // Tras 400.000 el 1 dic, el 5 ene lo debido es solo el interés de la cuota 2 (12.500); su capital ya se adelantó.
    const av = avance({ monthlyRatePpm: 20_000 });
    const pays = payWith(nu(), [av], '2026-12-01', 400_000);
    const only = paymentPreview(nu(), [av], pays, d('2027-01-05'), cop(12_500));
    expect(only.purchases).toEqual([{ purchaseId: 'av', commission: cop(0), interest: cop(12_500), capital: cop(0), advanceCapital: cop(0) }]);
    expect(only.advance.amount).toBe(0n);
    expect(only.advanceDueDates).toEqual([]);
    const more = paymentPreview(nu(), [av], pays, d('2027-01-05'), cop(62_500));
    expect(more.purchases).toEqual([{ purchaseId: 'av', commission: cop(0), interest: cop(12_500), capital: cop(0), advanceCapital: cop(50_000) }]);
    expect(more.advanceDueDates).toEqual([d('2027-03-18')]);
    expect(shown(more)).toBe(62_500n);
  });

  it('cuota con el interés ya fijado y aún no facturada: el interés va a intereses y el capital es adelanto', () => {
    const pv = paymentPreview(nu({ cutDay: undefined }), [avance({ monthlyRatePpm: 20_000 })], [], d('2026-11-04'), cop(35_000));
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(20_000), capital: cop(0), advanceCapital: cop(10_000) }]);
    expect(pv.advanceDueDates).toEqual([d('2026-12-18')]);
  });

  it('pagar el máximo: todo cuadra y nada queda por pagar', () => {
    const all = maxPayment(card(), [p1], [], on);
    const pv = paymentPreview(card(), [p1], [], on, all);
    expect(pv.purchases.map((p) => [p.purchaseId, p.interest.amount, p.capital.amount, p.advanceCapital.amount])).toEqual([['p1', 46_000n, 200_000n, 1_000_000n]]);
    expect(pv.advance.amount).toBe(1_000_000n);
    expect(shown(pv)).toBe(all.amount);
  });
});

describe('propiedades del reparto (simulación con generador fijo)', () => {
  let seed = 135792468n;
  const next = (max: bigint): bigint => {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
    return (seed >> 11n) % max;
  };
  const pick = <T,>(xs: readonly T[]): T => xs[Number(next(BigInt(xs.length)))];
  const amounts = [1n, 5n, 71n, 1_200_000n, 9_007_199_254_740_993n, 10n ** 20n + 7n];
  const counts = [1, 2, 3, 12, 72];
  const rates = [0, 1, 20_000, 100_000];

  it('suma exacta, nunca EXTRA, el plan no cambia, capital pagado ≤ D, comisión pagada ≤ comisión y todo cuadra con el estado', () => {
    let steps = 0;
    for (let scenario = 0; scenario < 120; scenario++) {
      const dueDay = Number(next(31n)) + 1;
      let cutDay: number | undefined;
      if (next(2n) === 0n) {
        cutDay = Number(next(31n)) + 1;
        if (cutDay === dueDay) cutDay = (cutDay % 31) + 1;
      }
      const c = card({ dueDay, cutDay, fee: next(3n) === 0n ? { kind: 'FIXED_MONTHLY', amount: cop(26_000) } : { kind: 'NONE' } });
      const purchases = Array.from({ length: Number(next(3n)) + 1 }, (_, i) => {
        const purchaseDate = new Date(Date.UTC(2026, 0, Number(next(28n)) + 1));
        const amount = pick(amounts);
        return make({
          id: `p${i}`,
          amount,
          commission: next(2n) === 0n ? cop(next(amount + 1n)) : undefined,
          installments: pick(counts),
          monthlyRatePpm: pick(rates),
          purchaseDate,
          firstDueDate: firstDueDateFor(purchaseDate, dueDay, cutDay),
          dueDayAnchor: dueDay,
        });
      });
      const payments: CardPayment[] = [];
      let day = d('2026-02-01');
      for (let step = 0; step < 14; step++) {
        day = addDaysUTC(day, Number(next(40n)) + 1);
        const due = cardDue(c, purchases, payments, day);
        const balances = purchaseBalances(c, purchases, payments, day);
        const max = maxPayment(c, purchases, payments, day).amount;
        if (max === 0n) break;
        const dueSum = due.reduce((a, x) => a + x.amount.amount, 0n);
        const amount = pick([1n, max, dueSum > 0n ? dueSum : 1n, next(max) + 1n, dueSum > 0n ? next(dueSum) + 1n : 1n]);
        const allocations = allocatePayment(due, cop(amount), { purchases: balances });
        expect(allocations.some((a) => a.kind === 'EXTRA')).toBe(false);
        const before = new Map(purchases.map((p) => [p.id, computeSchedule(p, payments, cutDay)]));
        // createCardPayment valida que la suma sea exacta y que nada vaya en cero.
        payments.push(createCardPayment({ id: `x${step}`, cardId: 'c1', seq: step + 1, paidOn: day, fromAccountId: 'a1', total: cop(amount), allocations, transactionIds: [] }));
        for (const p of purchases) {
          const after = computeSchedule(p, payments, cutDay);
          const old = new Map(before.get(p.id)!.map((r) => [r.number, r]));
          // El plan no se recorta ni se recalcula: mismas cuotas, fechas y capital.
          expect(after.length).toBe(before.get(p.id)!.length);
          let paid = 0n;
          for (const r of after) {
            paid += r.capitalPaid.amount;
            const was = old.get(r.number);
            expect(was).toBeDefined();
            expect(r.capitalDue.amount).toBe(was!.capitalDue.amount);
            expect(r.dueDate).toEqual(was!.dueDate);
          }
          expect(paid <= p.amount.amount).toBe(true);
          const commissionPaid = payments.flatMap((x) => x.allocations).reduce((a, x) => (x.kind === 'COMMISSION' && x.purchaseId === p.id ? a + x.amount.amount : a), 0n);
          expect(commissionPaid <= p.commission.amount).toBe(true);
        }
        // Deuda y compromisos se calculan con el corte de la tarjeta sin fallar y cuadran con el estado.
        const pending = purchaseBalances(c, purchases, payments, day).reduce((a, b) => a + b.pendingCapital.amount, 0n);
        expect(cardDebtWithPayments([c], purchases, payments).amount).toBe(pending);
        const commitments = cardCommitmentsWithPayments([c], purchases, payments, day, addDaysUTC(day, 3000));
        expect(commitments.every((x) => x.amount.isPositive())).toBe(true);
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(300);
  });
});
