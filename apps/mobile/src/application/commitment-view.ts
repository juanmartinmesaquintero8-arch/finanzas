import type { Commitment } from '@finanzas/domain';
import type { CommitmentView } from '@finanzas/ui';
import { isoDay } from './support';

/**
 * Un compromiso tal como lo ve la pantalla. Los de tarjeta llevan de qué tarjeta son, para juntarlos en Inicio
 * por tarjeta y fecha; si la tarjeta no aparece en `cardNames`, la línea queda sola (nunca «Pago de » sin nombre).
 */
export function commitmentView(c: Commitment, cardNames: ReadonlyMap<string, string>): CommitmentView {
  const view: CommitmentView = {
    scheduledExpenseId: c.scheduledExpenseId,
    description: c.description,
    accountId: c.accountId,
    date: isoDay(c.date),
    amount: c.amount.toJSON(),
  };
  const cardName = c.card && cardNames.get(c.card.cardId);
  if (!c.card || !cardName) return view;
  return { ...view, card: { cardId: c.card.cardId, cardName, part: c.card.part, hasInterest: c.card.interest.isPositive(), overdue: c.card.overdue } };
}
