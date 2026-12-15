import { describe, expect, it } from 'vitest';
import { cardSnapshot, maxPayment } from './card-due';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cop, d, nu } from './nu.fixtures';
import { allocatePayment } from './payment-allocation';

/**
 * Pagar el máximo reparte en todas las compras: el costo del reparto debe crecer en línea con ellas. Se compara el
 * mejor de varios tiempos con 500 y con 2.000 compras: en línea da ~4 veces; al cuadrado, ~16. El margen (9 veces)
 * deja pasar el ruido de una máquina ocupada y atrapa un reparto que vuelva a recorrer todo por cada compra.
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

function bestTime(count: number): number {
  const purchases = purchasesOf(count);
  const none: CardPayment[] = [];
  const { due, balances } = cardSnapshot(card, purchases, none, ON);
  const max = maxPayment(card, purchases, none, ON);
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    allocatePayment(due, max, { purchases: balances, dueDay: card.dueDay });
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe('reparto del pago máximo con muchas compras', () => {
  it('crece en línea con las compras, no al cuadrado', () => {
    bestTime(200); // calienta
    const small = bestTime(500);
    const big = bestTime(2_000);
    expect(big / Math.max(small, 0.5)).toBeLessThan(9);
  }, 60_000);
});
