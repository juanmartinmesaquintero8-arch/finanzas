import { cardSnapshot, cardStatement, type CardPayment, type CardPurchase, type CardSnapshot, type CardStatement, type CreditCard } from '@finanzas/domain';
import { CURRENCY } from './support';

/** Una tarjeta vista un día: sus compras, sus pagos en orden, lo debido y el extracto. */
export interface CardOnDay {
  purchases: CardPurchase[];
  payments: CardPayment[];
  snapshot: CardSnapshot;
  statement: CardStatement;
}

/**
 * El extracto de una tarjeta a partir de todas las compras y pagos. Es el único lugar que lo arma para mostrarlo:
 * la pantalla de la tarjeta y el aviso de Inicio dan así el mismo «Pago mínimo».
 */
export function cardOnDay(card: CreditCard, allPurchases: readonly CardPurchase[], allPayments: readonly CardPayment[], day: Date): CardOnDay {
  const purchases = allPurchases.filter((p) => p.cardId === card.id);
  const payments = allPayments.filter((p) => p.cardId === card.id).sort((a, b) => a.seq - b.seq);
  const snapshot = cardSnapshot(card, purchases, payments, day);
  return { purchases, payments, snapshot, statement: cardStatement(card, purchases, payments, day, CURRENCY, snapshot) };
}
