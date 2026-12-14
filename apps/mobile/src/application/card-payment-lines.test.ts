import { Money, type PaymentPreview } from '@finanzas/domain';
import { describe, expect, it } from 'vitest';
import { paymentLines } from './card-payment-lines';

const cop = (n: number) => Money.of(BigInt(n), 'COP');
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
type Part = PaymentPreview['purchases'][number];
/** Recibe 100.000 de lo debido y 200.000 de adelanto, con 24.000 de intereses y 5.000 de comisión: 329.000. */
const part = (over: Partial<Part> = {}): Part => ({
  purchaseId: 'p1',
  commission: cop(5_000),
  interest: cop(24_000),
  capital: cop(100_000),
  advanceCapital: cop(200_000),
  advanceDueDates: [d('2027-01-18'), d('2027-02-18')],
  ...over,
});
const names = new Map([['p1', 'Nevera'], ['p2', 'Sofá']]);
const total = (v: ReturnType<typeof paymentLines>) =>
  v.purchases.reduce((a, p) => a + BigInt(p.commission) + BigInt(p.interest) + BigInt(p.capital), BigInt(v.advance));

describe('paymentLines', () => {
  it('la que queda pagada suma el adelanto a su capital', () => {
    const view = paymentLines([part()], new Map([['p1', 329_000n]]), names);
    expect(view).toEqual({
      purchases: [{ purchaseId: 'p1', description: 'Nevera', commission: '5000', interest: '24000', capital: '300000', advanceCapital: '0', paidOff: true }],
      advance: '0',
      advanceDueDates: [],
    });
    expect(total(view)).toBe(329_000n);
  });

  // El reparto paga la comisión y el interés ya fijado antes de adelantar, así que hoy este caso no sale de un pago real.
  it.each([
    ['comisión', part({ commission: cop(4_000) }), 328_000n],
    ['intereses', part({ interest: cop(23_000) }), 328_000n],
  ])('con todo el capital cubierto pero debiendo %s, sigue debiendo: su adelanto va en la línea del adelanto', (_, p, sum) => {
    const view = paymentLines([p], new Map([['p1', 329_000n]]), names);
    expect(view.purchases).toMatchObject([{ capital: '100000', advanceCapital: '200000', paidOff: false }]);
    expect(view).toMatchObject({ advance: '200000', advanceDueDates: ['2027-01-18', '2027-02-18'] });
    expect(total(view)).toBe(sum);
  });

  it('une las fechas de las que siguen debiendo, en orden y sin repetir', () => {
    const later = part({ purchaseId: 'p2', advanceDueDates: [d('2026-12-18'), d('2027-01-18')] });
    const view = paymentLines([part(), later], new Map([['p1', 900_000n], ['p2', 900_000n]]), names);
    expect(view).toMatchObject({ advance: '400000', advanceDueDates: ['2026-12-18', '2027-01-18', '2027-02-18'] });
    expect(total(view)).toBe(658_000n);
  });
});
