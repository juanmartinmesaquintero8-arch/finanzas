import { DomainValidationError } from '../shared/domain-validation.error';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardSnapshot } from './card-due';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { CreditCard } from './credit-card';

/** ¿Se puede calcular la tarjeta con estos pagos? Lo mismo que se calcula al abrirla y al restaurar una copia. */
function readable(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): boolean {
  try {
    cardDebtWithPayments([card], purchases, payments);
    cardCommitmentsWithPayments([card], purchases, payments, on, on);
    cardSnapshot(card, purchases, payments, on);
    return true;
  } catch (e) {
    if (e instanceof DomainValidationError) return false;
    throw e;
  }
}

/**
 * El primer pago (en orden) desde el que la tarjeta ya no se puede calcular; null si se puede con todos.
 * Con los pagos anteriores a él sí se puede: deshaciendo desde el último hasta él, la tarjeta vuelve a abrir.
 * `on` es hoy (día calendario de Colombia). Sirve para revisar una tarjeta antes de guardarla, p. ej. con otro corte.
 */
export function firstBreakingPayment(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
): CardPayment | null {
  const own = purchases.filter((p) => p.cardId === card.id);
  const sorted = payments.filter((p) => p.cardId === card.id).sort((a, b) => a.seq - b.seq);
  if (readable(card, own, sorted, on)) return null;
  // Con 0 pagos se puede (`ok`), con `bad` no: se busca el primer largo que falla.
  let ok = 0;
  let bad = sorted.length;
  while (bad - ok > 1) {
    const mid = (ok + bad) >> 1;
    if (readable(card, own, sorted.slice(0, mid), on)) ok = mid;
    else bad = mid;
  }
  return sorted[bad - 1] ?? null;
}
