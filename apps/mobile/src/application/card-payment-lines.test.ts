import { Money, type PaymentPreview } from '@finanzas/domain';
import { describe, expect, it } from 'vitest';
import { paymentLines } from './card-payment-lines';

const cop = (n: number) => Money.of(BigInt(n), 'COP');
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
type Part = PaymentPreview['purchases'][number];
/** Recibe 100.000 de lo debido y 200.000 al pago siguiente, con 24.000 de intereses y 5.000 de comisión: 329.000. */
const part = (over: Partial<Part> = {}): Part => ({
  purchaseId: 'p1',
  commission: cop(5_000),
  interest: cop(24_000),
  capital: cop(100_000),
  advanceCapital: cop(200_000),
  advanceDueDates: [d('2027-01-18')],
  extra: cop(0),
  lowered: null,
  ...over,
});
const names = new Map([['p1', 'Nevera'], ['p2', 'Sofá']]);
const total = (v: ReturnType<typeof paymentLines>) =>
  v.purchases.reduce((a, p) => a + BigInt(p.commission) + BigInt(p.interest) + BigInt(p.capital) + BigInt(p.advanceCapital) + BigInt(p.extra), 0n);

describe('paymentLines', () => {
  it('la que queda pagada suma lo del pago siguiente a su capital', () => {
    const view = paymentLines([part()], new Map([['p1', 329_000n]]), names);
    expect(view).toEqual({
      purchases: [
        { purchaseId: 'p1', description: 'Nevera', commission: '5000', interest: '24000', capital: '300000', advanceCapital: '0', advanceDueDates: [], extra: '0', lowered: null, paidOff: true },
      ],
    });
    expect(total(view)).toBe(329_000n);
  });

  // El reparto paga la comisión y el interés ya fijado antes de adelantar, así que hoy este caso no sale de un pago real.
  it.each([
    ['comisión', part({ commission: cop(4_000) }), 328_000n],
    ['intereses', part({ interest: cop(23_000) }), 328_000n],
  ])('con todo el capital cubierto pero debiendo %s, sigue debiendo: lo del pago siguiente va aparte, con su fecha', (_, p, sum) => {
    const view = paymentLines([p], new Map([['p1', 329_000n]]), names);
    expect(view.purchases).toMatchObject([{ capital: '100000', advanceCapital: '200000', advanceDueDates: ['2027-01-18'], paidOff: false }]);
    expect(total(view)).toBe(sum);
  });

  it('lo que baja las cuotas siguientes va en su compra, con cuántas quedan y de cuánto', () => {
    const lowers = part({ capital: cop(0), interest: cop(0), commission: cop(0), advanceCapital: cop(100_000), extra: cop(40_000), lowered: { count: 3, amount: cop(86_667) } });
    const view = paymentLines([lowers], new Map([['p1', 400_000n]]), names);
    expect(view.purchases).toEqual([
      { purchaseId: 'p1', description: 'Nevera', commission: '0', interest: '0', capital: '0', advanceCapital: '100000', advanceDueDates: ['2027-01-18'], extra: '40000', lowered: { count: 3, amount: '86667' }, paidOff: false },
    ]);
    expect(total(view)).toBe(140_000n);
  });

  it('cada compra trae sus propias fechas, en orden y sin repetir', () => {
    const later = part({ purchaseId: 'p2', advanceDueDates: [d('2027-01-18'), d('2026-12-18'), d('2027-01-18')] });
    const view = paymentLines([part(), later], new Map([['p1', 900_000n], ['p2', 900_000n]]), names);
    expect(view.purchases.map((p) => [p.description, p.advanceDueDates])).toEqual([
      ['Nevera', ['2027-01-18']],
      ['Sofá', ['2026-12-18', '2027-01-18']],
    ]);
    expect(total(view)).toBe(658_000n);
  });
});
