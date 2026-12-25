import { Money } from '../money/money';
import { assertDomain } from '../shared/domain-validation.error';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';

/** Partes de comisión pagadas, por id de compra. `payments` son los de una sola tarjeta: se recorren una vez. */
export function commissionParts(payments: readonly CardPayment[]): Map<string, Money[]> {
  const parts = new Map<string, Money[]>();
  for (const p of payments) {
    for (const a of p.allocations) {
      if (a.kind !== 'COMMISSION') continue;
      const list = parts.get(a.purchaseId);
      if (list) list.push(a.amount);
      else parts.set(a.purchaseId, [a.amount]);
    }
  }
  return parts;
}

/**
 * Lo que falta de la comisión de una compra según las partes ya pagadas (`commissionParts`).
 * Sin comisión también se revisa: falla si se le pagó algo de más.
 */
export function commissionLeft(purchase: CardPurchase, paidParts: readonly Money[] = []): Money {
  const currency = purchase.commission.currency;
  const cap = purchase.paidInstallments > 0 || purchase.isClosed ? Money.zero(currency) : purchase.commission;
  const paid = Money.sum(paidParts, currency);
  assertDomain(!paid.greaterThan(cap), 'El pago supera la comisión de la compra');
  return cap.subtract(paid);
}

/**
 * Lo que falta de la comisión de una compra. 0 si la compra se registró con cuotas ya pagadas o está cerrada.
 * Falla si lo pagado supera la comisión.
 */
export function commissionOwed(purchase: CardPurchase, payments: readonly CardPayment[]): Money {
  return commissionLeft(purchase, commissionParts(payments.filter((p) => p.cardId === purchase.cardId)).get(purchase.id));
}
