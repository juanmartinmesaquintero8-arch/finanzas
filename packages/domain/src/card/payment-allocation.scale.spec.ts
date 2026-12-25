import { describe, expect, it } from 'vitest';
import { cardSnapshot, maxPayment } from './card-due';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cop, d, nu } from './nu.fixtures';
import { allocatePayment } from './payment-allocation';

/**
 * Pagar el máximo reparte en todas las compras: el trabajo del reparto debe crecer en línea con ellas. Se cuenta, sin
 * reloj, cuántos elementos entregan los recorridos de `Map` durante `allocatePayment` con 500 y con 2.000 compras:
 * en línea da 4 veces; si el reparto vuelve a recorrer todo lo repartido por cada compra, da ~16.
 */
const card = nu();
const ON = d('2026-11-01');
const purchasesOf = (count: number): CardPurchase[] =>
  Array.from({ length: count }, (_, i) =>
    CardPurchase.create({
      id: `p${i}`,
      cardId: 'c1',
      description: 'Compra',
      amount: cop(1_200_000 + i),
      installments: 12,
      monthlyRatePpm: 20_000,
      purchaseDate: new Date(Date.UTC(2026, 0, 1 + (i % 28))),
      firstDueDate: d('2026-02-18'),
      paidInstallments: 0,
      dueDayAnchor: 18,
    }),
  );

/** Elementos que entregan los recorridos de `Map` (values, keys, entries, for…of) mientras corre `run`. */
function mapSteps(run: () => void): number {
  const proto = Map.prototype as unknown as Record<'values' | 'keys' | 'entries', (this: Map<unknown, unknown>) => Iterator<unknown>>;
  const originals = { values: proto.values, keys: proto.keys, entries: proto.entries };
  let steps = 0;
  const counted = (original: (this: Map<unknown, unknown>) => Iterator<unknown>) =>
    function (this: Map<unknown, unknown>): IterableIterator<unknown> {
      const inner = original.call(this);
      const it: IterableIterator<unknown> = {
        next: () => {
          const r = inner.next();
          if (!r.done) steps++;
          return r;
        },
        [Symbol.iterator]: () => it,
      };
      return it;
    };
  const iterator = (Map.prototype as unknown as Record<symbol, unknown>)[Symbol.iterator];
  try {
    proto.values = counted(originals.values);
    proto.keys = counted(originals.keys);
    proto.entries = counted(originals.entries);
    (Map.prototype as unknown as Record<symbol, unknown>)[Symbol.iterator] = proto.entries;
    run();
  } finally {
    Object.assign(proto, originals);
    (Map.prototype as unknown as Record<symbol, unknown>)[Symbol.iterator] = iterator;
  }
  return steps;
}

function stepsFor(count: number): number {
  const purchases = purchasesOf(count);
  const none: CardPayment[] = [];
  const { due, balances } = cardSnapshot(card, purchases, none, ON);
  const max = maxPayment(card, purchases, none, ON);
  return mapSteps(() => allocatePayment(due, max, { purchases: balances, dueDay: card.dueDay }));
}

describe('reparto del pago máximo con muchas compras', () => {
  it('el trabajo crece en línea con las compras, no al cuadrado', () => {
    const small = stepsFor(500);
    const big = stepsFor(2_000);
    expect(small).toBeGreaterThan(0);
    expect(big).toBeLessThanOrEqual(4.5 * small);
  }, 60_000);
});
