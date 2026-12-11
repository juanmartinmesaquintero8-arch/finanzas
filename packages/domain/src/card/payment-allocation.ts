import { Money } from '../money/money';
import { assertDomain } from '../shared/domain-validation.error';
import { Allocation, CardPayment, createCardPayment, ExtraMode } from './card-payment';
import { CardPurchase } from './card-purchase';
import { beyondDue, cardDue, compareDue, DueItem, PurchaseBalance, purchaseBalances } from './card-due';
import { CreditCard, YearMonth } from './credit-card';
import { purchaseSchedule } from './purchase-schedule';

export interface AllocateOptions {
  purchases: readonly PurchaseBalance[];
}

/** `$1.234.567`, sin decimales. */
function pesos(amount: bigint): string {
  return `$${amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** La compra más antigua primero; en empate, su id. */
const byPurchase = (a: PurchaseBalance, b: PurchaseBalance): number =>
  a.purchase.purchaseDate.getTime() - b.purchase.purchaseDate.getTime() || a.purchase.id.localeCompare(b.purchase.id);

/**
 * Reparte un pago, sin preguntar nada:
 * 1) lo debido (`cardDue`): lo vencido y lo del periodo por fecha; en la misma fecha manejo, comisión, interés,
 *    capital; luego la compra más antigua y su id;
 * 2) la comisión aún no facturada, de la compra más antigua a la más nueva;
 * 3) el adelanto: las próximas cuotas (`advanceRows`) por fecha, compra más antigua, id y número; de cada una,
 *    primero su interés ya fijado (si su corte pasó) y luego su capital.
 * Nunca produce `EXTRA`: las cuotas no cambian de fecha, número ni capital. Las partes suman exactamente el pago.
 */
export function allocatePayment(due: readonly DueItem[], amount: Money, options: AllocateOptions): Allocation[] {
  assertDomain(amount.isPositive(), 'El pago debe ser mayor que cero.');
  const currency = amount.currency;
  const max = Money.sum(
    [...due.map((i) => i.amount), ...options.purchases.flatMap(beyondDue)],
    currency,
  );
  assertDomain(!amount.greaterThan(max), `El máximo que puedes pagar es ${pesos(max.amount)}.`);

  const zero = Money.zero(currency);
  const out = new Map<string, Allocation>();
  let rest = amount.amount;
  const take = (available: bigint): bigint => {
    const part = available < rest ? available : rest;
    rest -= part;
    return part;
  };
  const addCommission = (purchaseId: string, part: Money): void => {
    const key = `C:${purchaseId}`;
    const prev = out.get(key);
    out.set(key, { kind: 'COMMISSION', purchaseId, amount: prev?.kind === 'COMMISSION' ? prev.amount.add(part) : part });
  };
  const addInstallment = (purchaseId: string, number: number, interest: Money, capital: Money): void => {
    const key = `I:${purchaseId}:${number}`;
    const prev = out.get(key);
    const base = prev?.kind === 'INSTALLMENT' ? prev : { interest: zero, capital: zero };
    out.set(key, { kind: 'INSTALLMENT', purchaseId, number, interest: base.interest.add(interest), capital: base.capital.add(capital) });
  };

  // 1) Lo debido.
  const purchaseDates = new Map(options.purchases.map((b) => [b.purchase.id, b.purchase.purchaseDate.getTime()]));
  for (const item of [...due].sort(compareDue(purchaseDates))) {
    if (rest === 0n) break;
    const part = Money.of(take(item.amount.amount), currency);
    if (item.kind === 'FEE') {
      const key = `F:${item.month}`;
      const prev = out.get(key);
      out.set(key, { kind: 'FEE', month: item.month!, amount: prev?.kind === 'FEE' ? prev.amount.add(part) : part });
    } else if (item.kind === 'COMMISSION') addCommission(item.purchaseId!, part);
    else if (item.kind === 'INTEREST') addInstallment(item.purchaseId!, item.number!, part, zero);
    else addInstallment(item.purchaseId!, item.number!, zero, part);
  }

  // 2) La comisión aún no facturada.
  for (const b of [...options.purchases].sort(byPurchase)) {
    if (rest === 0n) break;
    const part = take(b.unbilledCommission.amount);
    if (part > 0n) addCommission(b.purchase.id, Money.of(part, currency));
  }

  // 3) El adelanto: las próximas cuotas, por fecha (interés ya fijado y capital).
  const targets = options.purchases
    .flatMap((b) => b.advanceRows.map((r) => ({ b, r })))
    .sort((x, y) => x.r.dueDate.getTime() - y.r.dueDate.getTime() || byPurchase(x.b, y.b) || x.r.number - y.r.number);
  for (const { b, r } of targets) {
    if (rest === 0n) break;
    const interest = take(r.fixedInterest.amount);
    const capital = take(r.capitalDue.amount - r.capitalPaid.amount);
    if (interest + capital > 0n) addInstallment(b.purchase.id, r.number, Money.of(interest, currency), Money.of(capital, currency));
  }
  return [...out.values()];
}

export interface PaymentOutcome {
  /** Cuotas que quedarían por pagar. */
  remainingInstallments: number;
  /** Valor de la próxima cuota (capital + interés); cero si no queda ninguna. */
  nextInstallment: Money;
  /** Vencimiento de la última cuota que quedaría; null si no queda ninguna. */
  lastDueDate: Date | null;
}

export interface PaymentPreview {
  allocations: Allocation[];
  fees: { month: YearMonth; amount: Money }[];
  purchases: { purchaseId: string; interest: Money; capital: Money; extraCapital: Money }[];
  extraCapital: Money;
  /** Por cada compra que recibe plata de más: cómo quedaría terminando antes y bajando la cuota. */
  outcomes: { purchaseId: string; SHORTEN: PaymentOutcome; LOWER: PaymentOutcome }[];
}

function outcome(purchase: CardPurchase, payments: readonly CardPayment[], cutDay: number | undefined, on: Date, currency: string): PaymentOutcome {
  const pending = purchaseSchedule(purchase, payments, cutDay, on).filter((r) => r.remaining.isPositive());
  return {
    remainingInstallments: pending.length,
    nextInstallment: pending[0]?.remaining ?? Money.zero(currency),
    lastDueDate: pending[pending.length - 1]?.dueDate ?? null,
  };
}

/** Desglose de un pago antes de confirmarlo: por compra, por manejo y, si hay plata de más, las dos opciones. */
export function paymentPreview(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  amount: Money,
): PaymentPreview {
  const currency = amount.currency;
  const balances = purchaseBalances(card, purchases, payments, on);
  const allocations = allocatePayment(cardDue(card, purchases, payments, on), amount, { purchases: balances });

  const fees: PaymentPreview['fees'] = [];
  const byPurchase = new Map<string, PaymentPreview['purchases'][number]>();
  const entry = (purchaseId: string) => {
    let e = byPurchase.get(purchaseId);
    if (!e) {
      e = { purchaseId, interest: Money.zero(currency), capital: Money.zero(currency), extraCapital: Money.zero(currency) };
      byPurchase.set(purchaseId, e);
    }
    return e;
  };
  for (const a of allocations) {
    if (a.kind === 'FEE') fees.push({ month: a.month, amount: a.amount });
    else if (a.kind === 'EXTRA') entry(a.purchaseId).extraCapital = entry(a.purchaseId).extraCapital.add(a.capital);
    else if (a.kind === 'INSTALLMENT') {
      const e = entry(a.purchaseId);
      e.interest = e.interest.add(a.interest);
      e.capital = e.capital.add(a.capital);
    }
  }

  const extras = allocations.filter((a): a is Extract<Allocation, { kind: 'EXTRA' }> => a.kind === 'EXTRA');
  const own = payments.filter((p) => p.cardId === card.id);
  const simulate = (extraMode: ExtraMode): CardPayment[] => [
    ...own,
    createCardPayment({
      id: 'preview',
      cardId: card.id,
      seq: own.reduce((max, p) => Math.max(max, p.seq), 0) + 1,
      paidOn: on,
      fromAccountId: card.paymentAccountId,
      total: amount,
      allocations,
      extraMode,
      transactionIds: [],
    }),
  ];
  const outcomes: PaymentPreview['outcomes'] = [];
  if (extras.length > 0) {
    const shorten = simulate('SHORTEN');
    const lower = simulate('LOWER');
    for (const extra of extras) {
      const purchase = balances.find((b) => b.purchase.id === extra.purchaseId)!.purchase;
      outcomes.push({
        purchaseId: purchase.id,
        SHORTEN: outcome(purchase, shorten, card.cutDay, on, currency),
        LOWER: outcome(purchase, lower, card.cutDay, on, currency),
      });
    }
  }

  return {
    allocations,
    fees,
    purchases: [...byPurchase.values()],
    extraCapital: Money.sum(extras.map((e) => e.capital), currency),
    outcomes,
  };
}
