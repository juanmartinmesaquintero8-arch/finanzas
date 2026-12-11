import { Money } from '../money/money';
import { assertDomain } from '../shared/domain-validation.error';
import { Allocation, CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { beyondDue, cardDue, compareDue, DueItem, PurchaseBalance, purchaseBalances } from './card-due';
import { CreditCard, YearMonth } from './credit-card';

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

/**
 * @deprecated Ya no hay opciones para la plata de más (siempre es adelanto). Se conserva solo mientras la app
 * (apps/mobile) deja de usarlo; `paymentPreview` ya no lo produce.
 */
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
  /** Por compra: `capital` es el de lo debido y `advanceCapital` el que adelanta cuotas aún no debidas. */
  purchases: { purchaseId: string; commission: Money; interest: Money; capital: Money; advanceCapital: Money }[];
  /** Capital de cuotas que aún no están en lo debido. */
  advance: Money;
  /** Vencimientos de las cuotas adelantadas, sin repetir y en orden. */
  advanceDueDates: Date[];
}

/**
 * Desglose de un pago antes de confirmarlo: manejo aparte y, por compra, comisión, interés, capital debido y adelanto.
 * Una parte de cuota es adelanto solo si lleva capital y esa cuota no tiene capital en lo debido (`cardDue`);
 * su interés, si lo hay, va siempre a intereses. Fees + Σ de las líneas de cada compra = el valor pagado.
 */
export function paymentPreview(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  amount: Money,
): PaymentPreview {
  const currency = amount.currency;
  const zero = Money.zero(currency);
  const balances = purchaseBalances(card, purchases, payments, on);
  const due = cardDue(card, purchases, payments, on);
  const allocations = allocatePayment(due, amount, { purchases: balances });
  const dueCapital = new Set<string>(due.filter((i) => i.kind === 'CAPITAL').map((i) => `${i.purchaseId}:${i.number}`));
  const dueDates = new Map<string, Date>(balances.flatMap((b) => b.schedule.map((r) => [`${b.purchase.id}:${r.number}`, r.dueDate] as const)));

  const fees: PaymentPreview['fees'] = [];
  const byPurchase = new Map<string, PaymentPreview['purchases'][number]>();
  const entry = (purchaseId: string) => {
    let e = byPurchase.get(purchaseId);
    if (!e) {
      e = { purchaseId, commission: zero, interest: zero, capital: zero, advanceCapital: zero };
      byPurchase.set(purchaseId, e);
    }
    return e;
  };
  const advanceDates = new Map<number, Date>();
  for (const a of allocations) {
    if (a.kind === 'FEE') fees.push({ month: a.month, amount: a.amount });
    else if (a.kind === 'COMMISSION') entry(a.purchaseId).commission = entry(a.purchaseId).commission.add(a.amount);
    else if (a.kind === 'INSTALLMENT') {
      const e = entry(a.purchaseId);
      const key = `${a.purchaseId}:${a.number}`;
      e.interest = e.interest.add(a.interest);
      if (a.capital.isPositive() && !dueCapital.has(key)) {
        e.advanceCapital = e.advanceCapital.add(a.capital);
        const date = dueDates.get(key)!;
        advanceDates.set(date.getTime(), date);
      } else e.capital = e.capital.add(a.capital);
    }
  }

  const list = [...byPurchase.values()];
  return {
    allocations,
    fees,
    purchases: list,
    advance: Money.sum(list.map((p) => p.advanceCapital), currency),
    advanceDueDates: [...advanceDates.entries()].sort(([x], [y]) => x - y).map(([, date]) => date),
  };
}
