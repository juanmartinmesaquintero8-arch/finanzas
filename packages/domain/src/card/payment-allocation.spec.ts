import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { Allocation, allocationAmount, CardPayment, createCardPayment, ExtraMode } from './card-payment';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardDue, maxPayment, purchaseBalances } from './card-due';
import { CreditCard, CreditCardProps } from './credit-card';
import { allocatePayment, extraModeFor, paymentPreview } from './payment-allocation';
import { computeSchedule } from './purchase-schedule';
import { avance, nu } from './nu.fixtures';
import { firstDueDateFor } from './installments';
import { fixedRandom, nextPaymentDay, randomCardScenario, randomPaymentAmount } from './card-scenarios.fixtures';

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
  allocatePayment(cardDue(c, ps, pays, on), cop(amount), { purchases: purchaseBalances(c, ps, pays, on), dueDay: c.dueDay });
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

describe('allocatePayment: comisión, pago siguiente y plata de más (como el banco)', () => {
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

  it('como el banco: después del pago siguiente, lo de más baja las cuotas de la compra más antigua, sin cambiar fechas', () => {
    const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: undefined });
    const allocations = allocate(nu(), [avance(), tv], [], d('2026-12-01'), 1_030_000);
    expect(flat(allocations)).toEqual([
      ['COMMISSION', 'av', null, 5_000n], ['INSTALLMENT', 'av', 1, 0n, 125_000n], ['INSTALLMENT', 'tv', 1, 0n, 300_000n],
      ['INSTALLMENT', 'av', 2, 0n, 125_000n], ['INSTALLMENT', 'tv', 2, 0n, 300_000n],
      ['EXTRA', 'av', null, 175_000n]]);
    const pays = [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(1_030_000), ...extraModeFor(allocations), allocations, transactionIds: [] })];
    expect(computeSchedule(avance(), pays, 28).map((r) => r.dueDate)).toEqual(computeSchedule(avance(), [], 28).map((r) => r.dueDate));
    // 750.000 − 175.000 = 575.000 en las 6 que siguen.
    expect(computeSchedule(avance(), pays, 28).map((r) => r.capitalDue.amount)).toEqual([125_000n, 125_000n, 95_834n, 95_834n, 95_833n, 95_833n, 95_833n, 95_833n]);
    expect(computeSchedule(tv, pays, 28)).toHaveLength(3);
    expect(cardDue(nu(), [avance(), tv], pays, d('2027-01-05'))).toEqual([]);
    expect(cardDue(nu(), [avance(), tv], pays, d('2027-02-01')).reduce((a, i) => a + i.amount.amount, 0n)).toBe(95_834n + 300_000n);
  });

  it('el adelanto baja el interés del corte siguiente (2 % MV: 17.500 → 12.500)', () => {
    const av = avance({ monthlyRatePpm: 20_000 });
    const al = (amount: number) => [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(amount),
      ...extraModeFor(allocate(nu(), [av], [], d('2026-12-01'), amount)), allocations: allocate(nu(), [av], [], d('2026-12-01'), amount), transactionIds: [] })];
    expect(computeSchedule(av, al(150_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(17_500n);
    expect(computeSchedule(av, al(400_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(12_500n);
  });

  it('pagos viejos con EXTRA (terminar antes o bajar la cuota) se leen igual y un pago nuevo encima paga el siguiente y baja las demás', () => {
    const old = (mode: ExtraMode) => createCardPayment({ id: 'old', cardId: 'c1', seq: 1, paidOn: d('2026-02-15'), fromAccountId: 'a1', total: cop(424_000), extraMode: mode,
      allocations: [inst(1, 24_000, 100_000), { kind: 'EXTRA', purchaseId: 'p1', capital: cop(300_000) }], transactionIds: [] });
    expect(computeSchedule(p1, [old('SHORTEN')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, ...Array(8).fill(100_000n)]);
    expect(computeSchedule(p1, [old('LOWER')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, 72_728n, 72_728n, 72_728n, ...Array(8).fill(72_727n)]);
    // 16.000 + 100.000 de la 2, 100.000 al pago siguiente (la 3) y 100.000 bajan las 6 que siguen (600.000 → 500.000).
    const next = allocate(card(), [p1], [old('SHORTEN')], d('2026-03-01'), 316_000);
    expect(flat(next)).toEqual([['INSTALLMENT', 'p1', 2, 16_000n, 100_000n], ['INSTALLMENT', 'p1', 3, 0n, 100_000n], ['EXTRA', 'p1', null, 100_000n]]);
    const both = [old('SHORTEN'), createCardPayment({ id: 'n', cardId: 'c1', seq: 2, paidOn: d('2026-03-01'), fromAccountId: 'a1', total: cop(316_000), ...extraModeFor(next), allocations: next, transactionIds: [] })];
    expect(both[1]!.extraMode).toBe('LOWER');
    expect(computeSchedule(p1, both).map((r) => r.dueDate)).toEqual(computeSchedule(p1, [old('SHORTEN')]).map((r) => r.dueDate));
    expect(computeSchedule(p1, both).map((r) => r.capitalDue.amount)).toEqual([100_000n, 100_000n, 100_000n, 83_334n, 83_334n, 83_333n, 83_333n, 83_333n, 83_333n]);
  });

  it('de lo de más: solo las cuotas del pago siguiente y el resto en EXTRA a la compra más antigua', () => {
    // Fuera de lo debido el 1 mar: el pago siguiente (15 abr) son las cuotas 3 de p1 y p2; luego p1 4..12 (900.000).
    const out = allocate(feeCard, [p1, p2], [], on, dueTotal + 450_000);
    expect(flat(out).slice(-3)).toEqual([['INSTALLMENT', 'p1', 3, 0n, 100_000n], ['INSTALLMENT', 'p2', 3, 0n, 100_000n], ['EXTRA', 'p1', null, 250_000n]]);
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
  /** Manejo + Σ (comisión + interés + capital + adelanto + lo que baja cuotas) de cada compra: siempre el valor pagado. */
  const shown = (pv: Preview): bigint =>
    pv.fees.reduce((a, f) => a + f.amount.amount, 0n) +
    pv.purchases.reduce((a, p) => a + p.commission.amount + p.interest.amount + p.capital.amount + p.advanceCapital.amount + p.extra.amount, 0n);
  const none = { extra: cop(0), lowered: null };
  const payWith = (c: CreditCard, ps: CardPurchase[], paidOn: string, amount: number): CardPayment[] => [
    createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d(paidOn), fromAccountId: 'a1', total: cop(amount),
      ...extraModeFor(allocate(c, ps, [], d(paidOn), amount)), allocations: allocate(c, ps, [], d(paidOn), amount), transactionIds: [] })];

  it('380.000 el 1 dic: 5.000 de comisión, 125.000 de capital, 125.000 al pago del 18 ene y 125.000 bajan las 6 que siguen', () => {
    const pv = paymentPreview(nu(), [avance()], [], d('2026-12-01'), cop(380_000));
    // 750.000 − 125.000 = 625.000 en 6: 104.167 las 4 primeras y 104.166 las 2 últimas.
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(0), capital: cop(125_000), advanceCapital: cop(125_000), advanceDueDates: [d('2027-01-18')],
      extra: cop(125_000), lowered: { count: 6, amount: cop(104_167) } }]);
    expect(pv.extraMode).toBe('LOWER');
    expect(shown(pv)).toBe(380_000n);
  });

  it('sin plata de más no hay adelanto; el manejo va aparte', () => {
    const pv = paymentPreview(feeCard, [p1, p2], [], on, cop(100_000));
    expect(pv.fees.map((f) => [f.month, f.amount.amount])).toEqual([['2026-01', 26_000n]]);
    expect(pv.purchases.map((p) => [p.purchaseId, p.commission.amount, p.interest.amount, p.capital.amount, p.advanceCapital.amount, p.advanceDueDates])).toEqual([
      ['p1', 0n, 24_000n, 32_000n, 0n, []],
      ['p2', 0n, 18_000n, 0n, 0n, []],
    ]);
    expect(shown(pv)).toBe(100_000n);
  });

  it('avance con comisión aún no facturada: la comisión sale en su línea y todo suma el pago', () => {
    const pv = paymentPreview(nu(), [avance()], [], d('2026-11-10'), cop(5_000 + 40_000));
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(0), capital: cop(0), advanceCapital: cop(40_000), advanceDueDates: [d('2026-12-18')], ...none }]);
    expect(shown(pv)).toBe(45_000n);
  });

  it('una cuota facturada con su capital ya adelantado: su interés va a intereses, sin fecha de adelanto en cero', () => {
    // Tras 400.000 el 1 dic (125.000 a la cuota 2 y 125.000 bajan las 6 que siguen a 104.167), el 5 ene lo debido es
    // solo el interés de la cuota 2 (12.500); su capital ya se adelantó.
    const av = avance({ monthlyRatePpm: 20_000 });
    const pays = payWith(nu(), [av], '2026-12-01', 400_000);
    const only = paymentPreview(nu(), [av], pays, d('2027-01-05'), cop(12_500));
    expect(only.purchases).toEqual([{ purchaseId: 'av', commission: cop(0), interest: cop(12_500), capital: cop(0), advanceCapital: cop(0), advanceDueDates: [], ...none }]);
    const more = paymentPreview(nu(), [av], pays, d('2027-01-05'), cop(62_500));
    expect(more.purchases).toEqual([{ purchaseId: 'av', commission: cop(0), interest: cop(12_500), capital: cop(0), advanceCapital: cop(50_000), advanceDueDates: [d('2027-02-18')], ...none }]);
    expect(shown(more)).toBe(62_500n);
  });

  it('cuota con el interés ya fijado y aún no facturada: el interés va a intereses y el capital es adelanto', () => {
    const pv = paymentPreview(nu({ cutDay: undefined }), [avance({ monthlyRatePpm: 20_000 })], [], d('2026-11-04'), cop(35_000));
    expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(20_000), capital: cop(0), advanceCapital: cop(10_000), advanceDueDates: [d('2026-12-18')], ...none }]);
  });

  it('con dos compras, cada una trae la fecha de su pago siguiente y lo de más baja las cuotas de la más antigua', () => {
    const corta = avance({ id: 'corta', amount: cop(200_000), installments: 2, commission: cop(0) });
    // Lo debido el 1 dic: 5.000 + 125.000 + 100.000. De más: 225.000 pagan enero de las dos y 60.000 bajan las cuotas
    // que siguen del avance (misma fecha de compra: decide el id).
    const pv = paymentPreview(nu(), [avance(), corta], [], d('2026-12-01'), cop(230_000 + 225_000 + 60_000));
    expect(pv.purchases.map((p) => [p.purchaseId, p.advanceCapital.amount, p.advanceDueDates, p.extra.amount]).sort()).toEqual([
      ['av', 125_000n, [d('2027-01-18')], 60_000n],
      ['corta', 100_000n, [d('2027-01-18')], 0n],
    ]);
  });

  it('pagar el máximo: todo cuadra y nada queda por pagar', () => {
    const all = maxPayment(card(), [p1], [], on);
    const pv = paymentPreview(card(), [p1], [], on, all);
    expect(pv.purchases.map((p) => [p.purchaseId, p.interest.amount, p.capital.amount, p.advanceCapital.amount])).toEqual([['p1', 46_000n, 200_000n, 1_000_000n]]);
    expect(shown(pv)).toBe(all.amount);
  });
});

describe('propiedades del reparto (simulación con generador fijo)', () => {
  it('suma exacta, mismas fechas, el capital de una cuota solo baja (y solo con EXTRA), capital pagado ≤ D, comisión pagada ≤ comisión y todo cuadra con el estado', () => {
    const rand = fixedRandom(135792468n);
    let steps = 0;
    let extras = 0;
    let lateFirstWithoutCut = 0;
    let inheritedPaid = 0;
    for (let scenario = 0; scenario < 120; scenario++) {
      const { card: c, purchases } = randomCardScenario(rand);
      if (c.cutDay === undefined && purchases.some((p) => p.firstDueDate.getTime() > firstDueDateFor(p.purchaseDate, c.dueDay, undefined).getTime())) lateFirstWithoutCut++;
      if (purchases.some((p) => p.paidInstallments > 0)) inheritedPaid++;
      const cutDay = c.cutDay;
      const payments: CardPayment[] = [];
      let day = d('2026-02-01');
      for (let step = 0; step < 14; step++) {
        day = nextPaymentDay(rand, day);
        const due = cardDue(c, purchases, payments, day);
        const balances = purchaseBalances(c, purchases, payments, day);
        const max = maxPayment(c, purchases, payments, day).amount;
        if (max === 0n) break;
        const dueSum = due.reduce((a, x) => a + x.amount.amount, 0n);
        const amount = randomPaymentAmount(rand, dueSum, max);
        const allocations = allocatePayment(due, cop(amount), { purchases: balances, dueDay: c.dueDay });
        const lowered = new Set(allocations.flatMap((a) => (a.kind === 'EXTRA' ? [a.purchaseId] : [])));
        if (lowered.size > 0) extras++;
        const before = new Map(purchases.map((p) => [p.id, computeSchedule(p, payments, cutDay)]));
        // createCardPayment valida que la suma sea exacta, que nada vaya en cero y que con EXTRA haya modo.
        payments.push(createCardPayment({ id: `x${step}`, cardId: 'c1', seq: step + 1, paidOn: day, fromAccountId: 'a1', total: cop(amount), ...extraModeFor(allocations), allocations, transactionIds: [] }));
        for (const p of purchases) {
          const after = computeSchedule(p, payments, cutDay);
          const old = new Map(before.get(p.id)!.map((r) => [r.number, r]));
          // Las fechas no cambian; sin EXTRA, tampoco el número de cuotas ni su capital; con EXTRA, el capital solo baja.
          if (!lowered.has(p.id)) expect(after.length).toBe(before.get(p.id)!.length);
          let paid = 0n;
          for (const r of after) {
            paid += r.capitalPaid.amount;
            const was = old.get(r.number);
            expect(was).toBeDefined();
            if (lowered.has(p.id)) expect(r.capitalDue.amount <= was!.capitalDue.amount).toBe(true);
            else expect(r.capitalDue.amount).toBe(was!.capitalDue.amount);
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
        if (amount === max) {
          // Pago total: no queda nada por pagar hoy ni después de las compras (solo manejos futuros).
          expect(maxPayment(c, purchases, payments, day).amount).toBe(0n);
          expect(cardDue(c, purchases, payments, addDaysUTC(day, 3000)).filter((i) => i.kind !== 'FEE')).toEqual([]);
        }
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(300);
    expect(extras).toBeGreaterThan(10);
    expect(lateFirstWithoutCut).toBeGreaterThan(0);
    expect(inheritedPaid).toBeGreaterThan(0);
  }, 20_000); // Tarda unos 3 s; con la máquina ocupada pasó de los 5 s por defecto.
});
