import { describe, expect, it } from 'vitest';
import { Allocation, allocationAmount, CardPayment, createCardPayment } from './card-payment';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { cardStatement } from './card-statement';
import { cop, d, nu } from './nu.fixtures';
import { paymentPreview } from './payment-allocation';
import { computeSchedule } from './purchase-schedule';
import { figuresDigest } from './stored-payments.fixtures';

/**
 * «Abonar como el banco» (§3 y §5 del diseño), con cifras inventadas. Tarjeta con pago el 18 y corte el 28.
 * Un avance de 600.000 a 6 cuotas de 100.000 al 2 %, con las cuotas 1 y 2 ya pagadas: quedan 4 (400.000).
 */
const card = nu();
const make = (o: Partial<CardPurchaseProps> = {}) =>
  CardPurchase.create({
    id: 'a',
    cardId: 'c1',
    description: 'Avance',
    amount: cop(600_000),
    installments: 6,
    purchaseDate: d('2026-07-05'),
    firstDueDate: d('2026-08-18'),
    monthlyRatePpm: 20_000,
    paidInstallments: 2,
    dueDayAnchor: 18,
    ...o,
  });

type Flat = (string | number | bigint)[];
const flat = (xs: readonly Allocation[]): Flat[] =>
  xs.map((a) =>
    a.kind === 'INSTALLMENT'
      ? ['I', a.purchaseId, a.number, a.interest.amount, a.capital.amount]
      : a.kind === 'EXTRA'
        ? ['E', a.purchaseId, a.capital.amount]
        : a.kind === 'COMMISSION'
          ? ['C', a.purchaseId, a.amount.amount]
          : ['F', a.month, a.amount.amount],
  );

/** Paga `amount` con el reparto nuevo y devuelve los pagos con este al final. */
function pay(purchases: CardPurchase[], payments: CardPayment[], on: string, amount: number): CardPayment[] {
  const pv = paymentPreview(card, purchases, payments, d(on), cop(amount));
  const payment = createCardPayment({
    id: `x${payments.length + 1}`,
    cardId: 'c1',
    seq: payments.length + 1,
    paidOn: d(on),
    fromAccountId: 'a1',
    total: cop(amount),
    ...(pv.extraMode ? { extraMode: pv.extraMode } : {}),
    allocations: pv.allocations,
    transactionIds: [],
  });
  return [...payments, payment];
}
const capitals = (p: CardPurchase, payments: CardPayment[]) => computeSchedule(p, payments, 28).map((r) => r.capitalDue.amount);

describe('abonar como el banco', () => {
  it('§6.4: 140.000 de más antes del corte: 100.000 al pago siguiente y 40.000 bajan las 3 que siguen a 86.667 / 86.667 / 86.666', () => {
    const a = make();
    const pv = paymentPreview(card, [a], [], d('2026-09-20'), cop(140_000));
    expect(flat(pv.allocations)).toEqual([['I', 'a', 3, 0n, 100_000n], ['E', 'a', 40_000n]]);
    expect(pv.extraMode).toBe('LOWER');
    const payments = pay([a], [], '2026-09-20', 140_000);
    expect(capitals(a, payments)).toEqual([100_000n, 100_000n, 100_000n, 86_667n, 86_667n, 86_666n]);
    // El extracto siguiente solo cobra los intereses del mes, sobre lo que queda: 2 % de 260.000.
    const next = cardStatement(card, [a], payments, d('2026-09-29'));
    expect([next.minimumPayment.amount, next.interest.amount, next.advance.amount]).toEqual([5_200n, 5_200n, 100_000n]);
  });

  it('el desglose dice cuánto va al pago siguiente y cuánto baja las cuotas que siguen, y en cuántas cuotas de cuánto quedan', () => {
    const pv = paymentPreview(card, [make()], [], d('2026-09-20'), cop(140_000));
    expect(pv.purchases).toEqual([
      {
        purchaseId: 'a',
        commission: cop(0),
        interest: cop(0),
        capital: cop(0),
        advanceCapital: cop(100_000),
        advanceDueDates: [d('2026-10-18')],
        extra: cop(40_000),
        lowered: { count: 3, amount: cop(86_667) },
      },
    ]);
  });

  it('sin plata de más que pase del pago siguiente no hay EXTRA ni modo', () => {
    const pv = paymentPreview(card, [make()], [], d('2026-09-20'), cop(60_000));
    expect(flat(pv.allocations)).toEqual([['I', 'a', 3, 0n, 60_000n]]);
    expect(pv.extraMode).toBeUndefined();
    expect(pv.purchases[0]).toMatchObject({ extra: cop(0), lowered: null });
  });

  it('pasado el corte, el pago siguiente es el de la fecha que sigue a la del extracto', () => {
    // El 1 oct la cuota 3 (18 oct) ya está en lo debido con su interés (2 % de 400.000); el pago siguiente es la cuota 4 (18 nov).
    const a = make();
    const due = 100_000 + 8_000;
    const pv = paymentPreview(card, [a], [], d('2026-10-01'), cop(due + 100_000 + 50_000));
    expect(flat(pv.allocations)).toEqual([['I', 'a', 3, 8_000n, 100_000n], ['I', 'a', 4, 0n, 100_000n], ['E', 'a', 50_000n]]);
    expect(capitals(a, pay([a], [], '2026-10-01', due + 150_000))).toEqual([100_000n, 100_000n, 100_000n, 100_000n, 75_000n, 75_000n]);
  });

  it('lo que sobra va a la compra más antigua hasta dejarla pagada (cuota por cuota, sin EXTRA), y luego a la siguiente', () => {
    const a = make();
    const b = make({ id: 'b', description: 'Mercado', amount: cop(300_000), installments: 3, paidInstallments: 0, purchaseDate: d('2026-08-20'), firstDueDate: d('2026-10-18') });
    // El pago siguiente (18 oct): cuota 3 de a y cuota 1 de b. Luego a tiene 300.000 por delante y b 200.000.
    const pv = paymentPreview(card, [b, a], [], d('2026-09-20'), cop(200_000 + 300_000 + 50_000));
    expect(flat(pv.allocations)).toEqual([
      ['I', 'a', 3, 0n, 100_000n], ['I', 'b', 1, 0n, 100_000n],
      ['I', 'a', 4, 0n, 100_000n], ['I', 'a', 5, 0n, 100_000n], ['I', 'a', 6, 0n, 100_000n], ['E', 'b', 50_000n]]);
    const payments = pay([a, b], [], '2026-09-20', 550_000);
    expect(capitals(a, payments)).toEqual([100_000n, 100_000n, 100_000n, 100_000n, 100_000n, 100_000n]);
    expect(computeSchedule(a, payments, 28).every((r) => r.capitalPaid.amount === r.capitalDue.amount)).toBe(true);
    expect(capitals(b, payments)).toEqual([100_000n, 75_000n, 75_000n]);
  });

  it('un pago viejo que adelantó a medias una cuota posterior: primero se completa esa cuota y lo demás baja las siguientes', () => {
    const a = make();
    const old = createCardPayment({
      id: 'old', cardId: 'c1', seq: 1, paidOn: d('2026-09-20'), fromAccountId: 'a1', total: cop(130_000),
      allocations: [{ kind: 'INSTALLMENT', purchaseId: 'a', number: 3, interest: cop(0), capital: cop(100_000) }, { kind: 'INSTALLMENT', purchaseId: 'a', number: 4, interest: cop(0), capital: cop(30_000) }],
      transactionIds: [],
    });
    const pv = paymentPreview(card, [a], [old], d('2026-09-25'), cop(100_000));
    expect(flat(pv.allocations)).toEqual([['I', 'a', 4, 0n, 70_000n], ['E', 'a', 30_000n]]);
    expect(capitals(a, pay([a], [old], '2026-09-25', 100_000))).toEqual([100_000n, 100_000n, 100_000n, 100_000n, 85_000n, 85_000n]);
  });

  it('una compra cuadrada con el extracto baja las cuotas de su plan ajustado', () => {
    const a = make({ paidInstallments: 0 }).adjust({
      madeOn: d('2026-09-20'), afterSeq: 0, dueDate: d('2026-10-18'), capital: cop(90_000), interest: cop(8_000), balance: cop(270_000), remaining: 3, nextDueDate: d('2026-11-18'), dueDayAnchor: 18,
    });
    // Lo debido el 21 sep: la cuota del extracto (98.000). Luego 90.000 al pago siguiente (la primera del saldo) y
    // 30.000 bajan las otras dos de 90.000 a 75.000.
    const pv = paymentPreview(card, [a], [], d('2026-09-21'), cop(98_000 + 90_000 + 30_000));
    expect(flat(pv.allocations)).toEqual([['I', 'a', 1, 8_000n, 90_000n], ['I', 'a', 2, 0n, 90_000n], ['E', 'a', 30_000n]]);
    expect(capitals(a, pay([a], [], '2026-09-21', 218_000))).toEqual([90_000n, 90_000n, 75_000n, 75_000n]);
  });

  it('pagar el máximo reparte todo exactamente y deja la compra sin deuda', () => {
    const a = make();
    const b = make({ id: 'b', amount: cop(300_000), installments: 3, paidInstallments: 0, purchaseDate: d('2026-08-20'), firstDueDate: d('2026-10-18') });
    for (const on of ['2026-09-20', '2026-10-01']) {
      const max = paymentPreview(card, [a, b], [], d(on), cop(1)).allocations && cardStatement(card, [a, b], [], d(on)).totalPayment.amount;
      const pv = paymentPreview(card, [a, b], [], d(on), cop(max));
      expect(pv.allocations.reduce((s, x) => s + allocationAmount(x).amount, 0n)).toBe(max);
      const payments = pay([a, b], [], on, Number(max));
      expect(cardStatement(card, [a, b], payments, d('2027-06-01')).totalPayment.amount).toBe(0n);
    }
  });
});

describe('computeSchedule: abonar de más solo pide saldado lo que ya se facturó', () => {
  const a = make();
  const payment = (on: string, allocations: Allocation[], seq = 1) =>
    createCardPayment({
      id: `y${seq}`, cardId: 'c1', seq, paidOn: d(on), fromAccountId: 'a1', extraMode: 'LOWER',
      total: cop(allocations.reduce((s, x) => s + allocationAmount(x).amount, 0n)), allocations, transactionIds: [],
    });
  const inst = (number: number, interest: number, capital: number): Allocation => ({ kind: 'INSTALLMENT', purchaseId: 'a', number, interest: cop(interest), capital: cop(capital) });
  const extra = (capital: number): Allocation => ({ kind: 'EXTRA', purchaseId: 'a', capital: cop(capital) });

  it('se puede: la cuota siguiente con su capital pagado y su interés aún sin fijar (su corte no ha llegado)', () => {
    expect(() => computeSchedule(a, [payment('2026-09-20', [inst(3, 0, 100_000), extra(40_000)])], 28)).not.toThrow();
  });

  it('el día del corte el interés aún no está fijado: también se puede', () => {
    expect(() => computeSchedule(a, [payment('2026-09-28', [inst(3, 0, 100_000), extra(40_000)])], 28)).not.toThrow();
  });

  it('no se puede con capital sin pagar antes de lo que se baja', () => {
    expect(() => computeSchedule(a, [payment('2026-09-20', [inst(3, 0, 99_999), extra(40_000)])], 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('no se puede si la cuota ya tiene su interés fijado (el corte pasó) y no se pagó', () => {
    expect(() => computeSchedule(a, [payment('2026-10-01', [inst(3, 0, 100_000), extra(40_000)])], 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('no se puede con una cuota vencida sin pagar, aunque no se toque', () => {
    expect(() => computeSchedule(a, [payment('2026-10-20', [extra(40_000)])], 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });
});

describe('deshacer un pago con plata de más', () => {
  it('quitarlo devuelve exactamente las cifras de antes', () => {
    const a = make();
    const b = make({ id: 'b', amount: cop(300_000), installments: 3, paidInstallments: 0, purchaseDate: d('2026-08-20'), firstDueDate: d('2026-10-18') });
    const first = pay([a, b], [], '2026-09-20', 120_000);
    const second = pay([a, b], first, '2026-10-02', 400_000);
    expect(second[1]!.allocations.some((x) => x.kind === 'EXTRA')).toBe(true);
    expect(figuresDigest(card, [a, b], second.slice(0, 1))).toBe(figuresDigest(card, [a, b], first));
    expect(figuresDigest(card, [a, b], second)).not.toBe(figuresDigest(card, [a, b], first));
  });
});
