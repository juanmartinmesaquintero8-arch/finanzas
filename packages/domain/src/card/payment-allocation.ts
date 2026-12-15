import { Money } from '../money/money';
import { assertDomain } from '../shared/domain-validation.error';
import { nextPaymentDate } from './billing-cycle';
import { lowerCapitals } from './capital-recalc';
import { Allocation, CardPayment, ExtraMode } from './card-payment';
import { CardPurchase } from './card-purchase';
import { AdvanceRow, beyondDue, CardSnapshot, compareDue, DueItem, PurchaseBalance, snapshotFor } from './card-due';
import { ScheduledInstallment } from './purchase-schedule';
import { CreditCard, YearMonth } from './credit-card';

export interface AllocateOptions {
  purchases: readonly PurchaseBalance[];
  /**
   * Día de pago de la tarjeta. El pago siguiente son las cuotas que vencen hasta la fecha de pago de la tarjeta en o
   * después de la primera cuota por adelantar (así entran las compras con un día de pago propio un día antes).
   * Sin él, solo las cuotas de esa primera fecha.
   */
  dueDay?: number;
}

/** El modo con que se guardan los pagos con plata de más: bajan las cuotas siguientes, como el banco. */
export const BANK_EXTRA_MODE: ExtraMode = 'LOWER';

/** El modo con que se guarda un reparto: `BANK_EXTRA_MODE` si lleva plata de más (`EXTRA`); si no, ninguno. */
export function extraModeFor(allocations: readonly Allocation[]): { extraMode?: ExtraMode } {
  return allocations.some((a) => a.kind === 'EXTRA') ? { extraMode: BANK_EXTRA_MODE } : {};
}

const touched = (r: ScheduledInstallment): boolean => r.capitalPaid.isPositive() || r.interestPaid.isPositive();

/**
 * Las cuotas que puede bajar la plata de más de una compra: las que siguen a la última que ya recibió algo o que
 * recibe algo en este pago (`numbers`). Antes de esa, todo tiene que quedar pagado.
 */
export function rowsToLower(schedule: readonly ScheduledInstallment[], numbers: Iterable<number>): ScheduledInstallment[] {
  let last = 0;
  for (const n of numbers) if (n > last) last = n;
  for (const r of schedule) if (touched(r) && r.number > last) last = r.number;
  return schedule.filter((r) => r.number > last);
}

/** `$1.234.567`, sin decimales. */
function pesos(amount: bigint): string {
  return `$${amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** La compra más antigua primero; en empate, su id. */
const byPurchase = (a: PurchaseBalance, b: PurchaseBalance): number =>
  a.purchase.purchaseDate.getTime() - b.purchase.purchaseDate.getTime() || a.purchase.id.localeCompare(b.purchase.id);

/**
 * Reparte un pago como el banco, sin preguntar nada:
 * 1) lo debido (`cardDue`): lo vencido y lo del periodo por fecha; en la misma fecha manejo, comisión, interés,
 *    capital; luego la compra más antigua y su id;
 * 2) la comisión aún no facturada, de la compra más antigua a la más nueva;
 * 3) el pago siguiente: solo las cuotas de la primera fecha por adelantar (ver `dueDay`), por compra más antigua, id
 *    y número; de cada una, primero su interés ya fijado (si su corte pasó) y luego su capital;
 * 4) lo que sobra, compra por compra (la más antigua primero, luego el id): primero termina de pagar las cuotas que
 *    un pago anterior dejó adelantadas a medias o con interés ya fijado; luego baja el capital de las cuotas que
 *    siguen (`EXTRA`, que se guarda con `BANK_EXTRA_MODE`) hasta su capital pendiente. Si alcanza para todo, la
 *    compra queda pagada cuota por cuota, sin `EXTRA`.
 * Las partes suman exactamente el pago.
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
  // La última cuota de cada compra que recibe algo de este pago: así el paso 4 no recorre todo el reparto por compra.
  const lastNumber = new Map<string, number>();
  const addInstallment = (purchaseId: string, number: number, interest: Money, capital: Money): void => {
    if (number > (lastNumber.get(purchaseId) ?? 0)) lastNumber.set(purchaseId, number);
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

  // 3) El pago siguiente: las cuotas de la primera fecha por adelantar.
  const rows = options.purchases.flatMap((b) => b.advanceRows.map((r) => ({ b, r })));
  const first = rows.reduce((min, { r }) => Math.min(min, r.dueDate.getTime()), Number.POSITIVE_INFINITY);
  const limit =
    first === Number.POSITIVE_INFINITY || options.dueDay === undefined ? first : nextPaymentDate(new Date(first), options.dueDay).getTime();
  // Lo que le falta a una cuota por adelantar, descontando lo que ya recibe de este mismo pago.
  const pay = (b: PurchaseBalance, r: AdvanceRow): void => {
    const prev = out.get(`I:${b.purchase.id}:${r.number}`);
    const given = prev?.kind === 'INSTALLMENT' ? prev : { interest: zero, capital: zero };
    const interest = take(r.fixedInterest.amount - given.interest.amount);
    const capital = take(r.capitalDue.amount - r.capitalPaid.amount - given.capital.amount);
    if (interest + capital > 0n) addInstallment(b.purchase.id, r.number, Money.of(interest, currency), Money.of(capital, currency));
  };
  const next = rows
    .filter(({ r }) => r.dueDate.getTime() <= limit)
    .sort((x, y) => byPurchase(x.b, y.b) || x.r.number - y.r.number);
  for (const { b, r } of next) {
    if (rest === 0n) break;
    pay(b, r);
  }

  // 4) Lo que sobra: termina lo que quedó a medias y baja las cuotas que siguen, compra por compra.
  for (const b of [...options.purchases].sort(byPurchase)) {
    if (rest === 0n) break;
    const id = b.purchase.id;
    // Lo que no se puede bajar: hasta la última cuota ya tocada o con interés ya fijado por pagar.
    const fixed = b.advanceRows.filter((r) => r.fixedInterest.isPositive()).map((r) => r.number);
    const lower = new Set(rowsToLower(b.schedule, [lastNumber.get(id) ?? 0, ...fixed]).map((r) => r.number));
    for (const r of b.advanceRows) {
      if (rest === 0n) break;
      if (!lower.has(r.number)) pay(b, r);
    }
    const lowerable = b.advanceRows.filter((r) => lower.has(r.number));
    const capacity = lowerable.reduce((a, r) => a + r.capitalDue.amount - r.capitalPaid.amount, 0n);
    if (rest === 0n || capacity === 0n) continue;
    if (rest >= capacity) {
      for (const r of lowerable) pay(b, r);
      continue;
    }
    out.set(`E:${id}`, { kind: 'EXTRA', purchaseId: id, capital: Money.of(take(capacity), currency) });
  }
  return [...out.values()];
}

export interface PaymentPreview {
  allocations: Allocation[];
  /** Con qué modo se guarda el pago: `BANK_EXTRA_MODE` si lleva plata de más (`EXTRA`); si no, ninguno. */
  extraMode?: ExtraMode;
  fees: { month: YearMonth; amount: Money }[];
  /**
   * Por compra: `capital` es el de lo debido, `advanceCapital` el que adelanta cuotas aún no debidas y
   * `advanceDueDates` los vencimientos de esas cuotas, en orden. `extra` baja el capital de las cuotas que siguen y
   * `lowered` dice cómo quedan: cuántas y la mayor (las demás llevan lo mismo o un peso menos); null sin `extra`.
   */
  purchases: {
    purchaseId: string;
    commission: Money;
    interest: Money;
    capital: Money;
    advanceCapital: Money;
    advanceDueDates: Date[];
    extra: Money;
    lowered: { count: number; amount: Money } | null;
  }[];
}

/**
 * Desglose de un pago antes de confirmarlo: manejo aparte y, por compra, comisión, interés, capital debido y adelanto.
 * Una parte de cuota es adelanto solo si lleva capital y esa cuota no tiene capital en lo debido (`cardDue`);
 * su interés, si lo hay, va siempre a intereses. Fees + Σ de las líneas de cada compra = el valor pagado.
 * `snapshot`: el `cardSnapshot` de estos mismos datos, si ya se tiene; falla si es de otros.
 */
export function paymentPreview(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  amount: Money,
  snapshot?: CardSnapshot,
): PaymentPreview {
  const currency = amount.currency;
  const zero = Money.zero(currency);
  const { due, balances } = snapshotFor(card, purchases, payments, on, snapshot);
  const allocations = allocatePayment(due, amount, { purchases: balances, dueDay: card.dueDay });
  const dueCapital = new Set<string>(due.filter((i) => i.kind === 'CAPITAL').map((i) => `${i.purchaseId}:${i.number}`));
  const dueDates = new Map<string, Date>(balances.flatMap((b) => b.schedule.map((r) => [`${b.purchase.id}:${r.number}`, r.dueDate] as const)));

  const fees: PaymentPreview['fees'] = [];
  const byPurchase = new Map<string, PaymentPreview['purchases'][number]>();
  const entry = (purchaseId: string) => {
    let e = byPurchase.get(purchaseId);
    if (!e) {
      e = { purchaseId, commission: zero, interest: zero, capital: zero, advanceCapital: zero, advanceDueDates: [], extra: zero, lowered: null };
      byPurchase.set(purchaseId, e);
    }
    return e;
  };
  for (const a of allocations) {
    if (a.kind === 'FEE') fees.push({ month: a.month, amount: a.amount });
    else if (a.kind === 'COMMISSION') entry(a.purchaseId).commission = entry(a.purchaseId).commission.add(a.amount);
    else if (a.kind === 'INSTALLMENT') {
      const e = entry(a.purchaseId);
      const key = `${a.purchaseId}:${a.number}`;
      e.interest = e.interest.add(a.interest);
      if (a.capital.isPositive() && !dueCapital.has(key)) {
        e.advanceCapital = e.advanceCapital.add(a.capital);
        e.advanceDueDates.push(dueDates.get(key)!);
      } else e.capital = e.capital.add(a.capital);
    } else entry(a.purchaseId).extra = entry(a.purchaseId).extra.add(a.capital);
  }

  // Cómo quedan las cuotas que baja la plata de más: el mismo recálculo con que se leerá el pago guardado.
  const balanceOf = new Map(balances.map((b) => [b.purchase.id, b]));
  const numbersOf = new Map<string, number[]>();
  for (const a of allocations) {
    if (a.kind !== 'INSTALLMENT') continue;
    const list = numbersOf.get(a.purchaseId);
    if (list) list.push(a.number);
    else numbersOf.set(a.purchaseId, [a.number]);
  }
  for (const e of byPurchase.values()) {
    if (!e.extra.isPositive()) continue;
    const b = balanceOf.get(e.purchaseId)!;
    const numbers = numbersOf.get(e.purchaseId) ?? [];
    const old = rowsToLower(b.schedule, numbers).map((r) => r.capitalDue.amount);
    const next = lowerCapitals(old, old.reduce((x, y) => x + y, 0n) - e.extra.amount);
    e.lowered = { count: next.length, amount: Money.of(next[0] ?? 0n, currency) };
  }

  return { allocations, ...extraModeFor(allocations), fees, purchases: [...byPurchase.values()] };
}
