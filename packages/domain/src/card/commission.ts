import { Money } from '../money/money';
import { assertDomain } from '../shared/domain-validation.error';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';

/**
 * Lo que falta de la comisión de una compra. 0 si la compra se registró con cuotas ya pagadas o está cerrada.
 * Falla si lo pagado supera la comisión.
 */
export function commissionOwed(purchase: CardPurchase, payments: readonly CardPayment[]): Money {
  const currency = purchase.commission.currency;
  const cap = purchase.paidInstallments > 0 || purchase.isClosed ? Money.zero(currency) : purchase.commission;
  const paid = Money.sum(
    payments
      .filter((p) => p.cardId === purchase.cardId)
      .flatMap((p) => p.allocations)
      .flatMap((a) => (a.kind === 'COMMISSION' && a.purchaseId === purchase.id ? [a.amount] : [])),
    currency,
  );
  assertDomain(!paid.greaterThan(cap), 'El pago supera la comisión de la compra');
  return cap.subtract(paid);
}
