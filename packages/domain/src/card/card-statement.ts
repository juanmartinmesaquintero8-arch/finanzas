import { Money } from '../money/money';
import { addDaysUTC, startOfDayUTC } from '../shared/date';
import { isBilled, nextPaymentDate } from './billing-cycle';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { beyondDue, CardSnapshot, DueItem, snapshotFor } from './card-due';
import { CreditCard } from './credit-card';

/** Resumen de la tarjeta para la próxima fecha de pago, como el extracto del banco. */
export interface CardStatement {
  /** Fecha límite: la próxima fecha de pago. */
  dueDate: Date;
  /**
   * Periodo del extracto (del día siguiente al corte anterior hasta el corte); null si la tarjeta no tiene corte.
   * `closed`: su corte ya pasó (`isBilled`). Mientras es false, las cuotas de `dueDate` aún no están en `minimumPayment`.
   */
  period: { from: Date; to: Date; closed: boolean } | null;
  /** Capital vencido y del periodo, contando lo ya adelantado (`advance`). */
  installments: Money;
  interest: Money;
  fees: Money;
  commissions: Money;
  /** Capital de las cuotas del periodo pagado antes de que se facturaran ("Adelanto aplicado"). */
  advance: Money;
  /** installments + interest + fees + commissions − advance (= Σ de `cardDue`). */
  minimumPayment: Money;
  /** Lo más que se puede pagar hoy (`maxPayment`). */
  totalPayment: Money;
}

/**
 * Resumen de la tarjeta al día `on` (día calendario de Colombia como fecha UTC a medianoche).
 * `snapshot`: el `cardSnapshot` de estos mismos datos, si ya se tiene; falla si es de otros.
 */
export function cardStatement(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  currency = 'COP',
  snapshot?: CardSnapshot,
): CardStatement {
  const today = startOfDayUTC(on).getTime();
  const dueDate = nextPaymentDate(on, card.dueDay);
  const until = dueDate.getTime();
  const { due, balances } = snapshotFor(card, purchases, payments, on, snapshot);
  const cur = due[0]?.amount.currency ?? balances[0]?.purchase.amount.currency ?? currency;
  const sumOf = (kind: DueItem['kind']) => Money.sum(due.filter((i) => i.kind === kind).map((i) => i.amount), cur);

  const advance = Money.sum(
    balances.flatMap((b) => b.schedule.filter((r) => isBilled(r, today, until) && r.dueDate.getTime() >= today).map((r) => r.capitalAdvanced)),
    cur,
  );
  const interest = sumOf('INTEREST');
  const fees = sumOf('FEE');
  const commissions = sumOf('COMMISSION');
  const installments = sumOf('CAPITAL').add(advance);
  const minimumPayment = Money.sum(due.map((i) => i.amount), cur);
  const totalPayment = minimumPayment.add(Money.sum(balances.flatMap(beyondDue), cur));

  let period: CardStatement['period'] = null;
  const cuts = card.cuts;
  if (cuts !== undefined) {
    // Del día siguiente al corte del extracto anterior hasta el de este: si el corte cambió, cada uno con el que regía.
    const to = cuts.cutForDue(dueDate);
    period = { from: addDaysUTC(cuts.previousCut(dueDate), 1), to, closed: isBilled({ cutDate: to, dueDate }, today, until) };
  }
  return { dueDate, period, installments, interest, fees, commissions, advance, minimumPayment, totalPayment };
}
