import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { dueAfter } from './billing-cycle';
import { CardPurchase } from './card-purchase';
import { CreditCard } from './credit-card';
import { firstDueDateFor } from './installments';

/** Generador fijo (LCG de 64 bits): mismas cifras en cada corrida. */
export function fixedRandom(seed: bigint) {
  let state = seed;
  const next = (max: bigint): bigint => {
    state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
    return (state >> 11n) % max;
  };
  const pick = <T,>(xs: readonly T[]): T => xs[Number(next(BigInt(xs.length)))];
  return { next, pick };
}
export type FixedRandom = ReturnType<typeof fixedRandom>;

const cop = (n: bigint | number) => Money.of(n, 'COP');
const AMOUNTS = [1n, 5n, 71n, 1_200_000n, 9_007_199_254_740_993n, 10n ** 20n + 7n];
const COUNTS = [1, 2, 3, 12, 72];
const RATES = [0, 1, 20_000, 100_000];

/**
 * Tarjeta `c1` al azar (día de pago, corte opcional, manejo opcional) con 1 a 3 compras de enero de 2026, con o sin comisión.
 * Algunas traen cuotas ya pagadas al registrarlas, y sin corte la cuota 1 puede vencer uno o dos meses más tarde: su interés
 * queda fijado antes de que la cuota entre en lo debido.
 */
export function randomCardScenario(r: FixedRandom): { card: CreditCard; purchases: CardPurchase[] } {
  const dueDay = Number(r.next(31n)) + 1;
  let cutDay: number | undefined;
  if (r.next(2n) === 0n) {
    cutDay = Number(r.next(31n)) + 1;
    if (cutDay === dueDay) cutDay = (cutDay % 31) + 1;
  }
  const card = CreditCard.create({
    id: 'c1',
    name: 'Visa',
    dueDay,
    cutDay,
    paymentAccountId: 'a1',
    fee: r.next(3n) === 0n ? { kind: 'FIXED_MONTHLY', amount: cop(26_000) } : { kind: 'NONE' },
    feeStartMonth: '2026-01',
  });
  const purchases = Array.from({ length: Number(r.next(3n)) + 1 }, (_, i) => {
    const purchaseDate = new Date(Date.UTC(2026, 0, Number(r.next(28n)) + 1));
    const amount = r.pick(AMOUNTS);
    const installments = r.pick(COUNTS);
    let firstDueDate = firstDueDateFor(purchaseDate, dueDay, cutDay);
    if (cutDay === undefined) for (let later = r.next(3n); later > 0n; later--) firstDueDate = dueAfter(firstDueDate, dueDay);
    return CardPurchase.create({
      id: `p${i}`,
      cardId: 'c1',
      description: 'Compra',
      amount: cop(amount),
      commission: r.next(2n) === 0n ? cop(r.next(amount + 1n)) : undefined,
      installments,
      monthlyRatePpm: r.pick(RATES),
      purchaseDate,
      firstDueDate,
      paidInstallments: r.next(4n) === 0n ? Number(r.next(BigInt(installments))) + 1 : 0,
      dueDayAnchor: dueDay,
    });
  });
  return { card, purchases };
}

/** Día del próximo pago: de 1 a 40 días después. */
export const nextPaymentDay = (r: FixedRandom, day: Date): Date => addDaysUTC(day, Number(r.next(40n)) + 1);

/** Valor del pago: 1, el máximo, lo debido, o algo al azar hasta el máximo o hasta lo debido. */
export function randomPaymentAmount(r: FixedRandom, dueSum: bigint, max: bigint): bigint {
  return r.pick([1n, max, dueSum > 0n ? dueSum : 1n, r.next(max) + 1n, dueSum > 0n ? r.next(dueSum) + 1n : 1n]);
}
