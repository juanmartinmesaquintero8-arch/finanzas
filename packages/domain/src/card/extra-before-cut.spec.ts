import { describe, expect, it } from 'vitest';
import { Allocation, CardPayment, createCardPayment, ExtraMode } from './card-payment';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { cardStatement } from './card-statement';
import { cop, d, nu } from './nu.fixtures';
import { computeSchedule } from './purchase-schedule';

/**
 * Pagos guardados como los guarda la versión siguiente («abonar como el banco»): el capital del pago siguiente antes de
 * su corte, sin interés, y lo demás como EXTRA con LOWER. Esta versión debe poder leerlos aunque la compra tenga interés.
 * Cifras inventadas. Tarjeta con pago el 18 y corte el 28; avance de 600.000 a 6 cuotas al 2 %, con 2 ya pagadas.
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

const inst = (number: number, interest: number, capital: number): Allocation => ({ kind: 'INSTALLMENT', purchaseId: 'a', number, interest: cop(interest), capital: cop(capital) });
const extra = (capital: number): Allocation => ({ kind: 'EXTRA', purchaseId: 'a', capital: cop(capital) });
const sum = (xs: Allocation[]) => xs.reduce((a, x) => a + (x.kind === 'INSTALLMENT' ? x.interest.amount + x.capital.amount : x.kind === 'EXTRA' ? x.capital.amount : x.amount.amount), 0n);
const pay = (seq: number, on: string, allocations: Allocation[], extraMode?: ExtraMode): CardPayment =>
  createCardPayment({ id: `x${seq}`, cardId: 'c1', seq, paidOn: d(on), fromAccountId: 'a1', total: cop(sum(allocations)), allocations, extraMode, transactionIds: [] });
const capitals = (p: CardPurchase, payments: CardPayment[]) => computeSchedule(p, payments, 28).map((r) => r.capitalDue.amount);

describe('abonos guardados por la versión siguiente', () => {
  it('140.000 de más antes del corte: 100.000 al pago siguiente y 40.000 bajan las 3 que siguen a 86.667 / 86.667 / 86.666', () => {
    const a = make();
    const payments = [pay(1, '2026-09-20', [inst(3, 0, 100_000), extra(40_000)], 'LOWER')];
    expect(capitals(a, payments)).toEqual([100_000n, 100_000n, 100_000n, 86_667n, 86_667n, 86_666n]);
    // El extracto siguiente solo cobra los intereses del mes, sobre lo que queda: 2 % de 260.000.
    const next = cardStatement(card, [a], payments, d('2026-09-29'));
    expect([next.minimumPayment.amount, next.interest.amount, next.advance.amount]).toEqual([5_200n, 5_200n, 100_000n]);
  });

  it('pasado el corte: la cuota facturada con su interés, la siguiente solo capital, y lo demás baja las 2 últimas', () => {
    const a = make();
    const payments = [pay(1, '2026-10-01', [inst(3, 8_000, 100_000), inst(4, 0, 100_000), extra(50_000)], 'LOWER')];
    expect(capitals(a, payments)).toEqual([100_000n, 100_000n, 100_000n, 100_000n, 75_000n, 75_000n]);
  });

  it('sigue exigiendo pagado el capital de las cuotas anteriores al abono', () => {
    const payments = [pay(1, '2026-09-20', [inst(4, 0, 100_000), extra(40_000)], 'LOWER')];
    expect(() => computeSchedule(make(), payments, 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('sigue exigiendo el capital completo de la cuota del pago siguiente', () => {
    const payments = [pay(1, '2026-09-20', [inst(3, 0, 99_999), inst(4, 0, 100_000), extra(40_000)], 'LOWER')];
    expect(() => computeSchedule(make(), payments, 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('sigue exigiendo el interés de una cuota cuyo corte ya pasó', () => {
    // La cuota 3 cortó el 28 sep con 8.000 de interés; el abono del 1 oct no lo paga.
    const payments = [pay(1, '2026-10-01', [inst(3, 0, 100_000), inst(4, 0, 100_000), extra(50_000)], 'LOWER')];
    expect(() => computeSchedule(make(), payments, 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('sigue rechazando un abono con una cuota vencida sin pagar', () => {
    // La cuota 3 venció el 18 oct y no se pagó; el 20 oct no se puede abonar de más.
    const payments = [pay(1, '2026-10-20', [extra(40_000)], 'LOWER')];
    expect(() => computeSchedule(make(), payments, 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
  });

  it('sigue exigiendo el interés que fijó el extracto, aunque su corte no haya llegado el día del pago', () => {
    const a = make({ paidInstallments: 0 }).adjust({
      madeOn: d('2026-10-05'),
      afterSeq: 0,
      dueDate: d('2026-10-18'),
      capital: cop(100_000),
      interest: cop(8_000),
      balance: cop(300_000),
      remaining: 3,
      nextDueDate: d('2026-11-18'),
      dueDayAnchor: 18,
    });
    // La fila del extracto corta el 4 oct, después del pago del 20 sep: su interés está fijado y no se pagó.
    const payments = [pay(1, '2026-09-20', [inst(1, 0, 100_000), extra(40_000)], 'LOWER')];
    expect(() => computeSchedule(a, payments, 28)).toThrow('Antes de abonar de más hay que pagar lo facturado.');
    // Con ese interés pagado, el mismo abono sí carga.
    const paid = [pay(1, '2026-09-20', [inst(1, 8_000, 100_000), extra(40_000)], 'LOWER')];
    expect(capitals(a, paid)).toEqual([100_000n, 86_667n, 86_667n, 86_666n]);
  });
});
