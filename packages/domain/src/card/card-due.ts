import { Money } from '../money/money';
import { Commitment } from '../projection/projection-engine';
import { startOfDayUTC } from '../shared/date';
import { assertDomain } from '../shared/domain-validation.error';
import { isBilled, nextPaymentDate } from './billing-cycle';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardFeesDue, cardLine, commissionCommitment, monthInWords } from './card-commitments';
import { commissionLeft, commissionParts } from './commission';
import { CreditCard, YearMonth } from './credit-card';
import type { CutInput } from './cut-schedule';
import { computeSchedule, firstInstallmentBilling, purchaseSchedule, ScheduledInstallment } from './purchase-schedule';
import { installmentLabel } from './statement-adjustment';

/** Algo que se debe hoy en una tarjeta, ya sin lo pagado. */
export interface DueItem {
  kind: 'FEE' | 'COMMISSION' | 'INTEREST' | 'CAPITAL';
  purchaseId?: string;
  number?: number;
  month?: YearMonth;
  dueDate: Date;
  amount: Money;
  /** Vencido: `dueDate` antes de hoy. Si no, es del periodo actual. */
  overdue: boolean;
}

/** Cuota fuera de lo debido que puede recibir adelanto. */
export interface AdvanceRow extends ScheduledInstallment {
  /** Interés que falta si su corte ya pasó (ya está fijado); cero si el corte aún no llega (pagar antes lo baja). */
  fixedInterest: Money;
}

/** Estado de una compra abierta para repartir un pago. */
export interface PurchaseBalance {
  purchase: CardPurchase;
  schedule: ScheduledInstallment[];
  /** Capital que aún se debe (todas las cuotas). */
  pendingCapital: Money;
  /** Capital que se puede adelantar: el pendiente menos el que ya está en lo debido (Σ del capital de `advanceRows`). */
  extraCapacity: Money;
  /** Interés ya fijado (corte pasado) de cuotas que aún no entran en lo debido: Σ `fixedInterest` de `advanceRows`. */
  unbilledInterest: Money;
  /**
   * Cuotas fuera de lo debido (aún no facturadas o de un periodo posterior) con capital por pagar o con interés
   * ya fijado por pagar: las que recibe el adelanto.
   */
  advanceRows: AdvanceRow[];
  /** Comisión que falta, facturada o no. */
  commissionOwed: Money;
  /** La parte de `commissionOwed` que aún no entra en `cardDue`. */
  unbilledCommission: Money;
}

/** La tarjeta en un día: lo debido (`cardDue`) y el estado de cada compra abierta (`purchaseBalances`). */
export interface CardSnapshot {
  due: DueItem[];
  balances: PurchaseBalance[];
  /** Con qué se calculó (`day` en milisegundos UTC): quien lo reutiliza comprueba que sea lo mismo que le pasan. */
  source: { card: CreditCard; purchases: readonly CardPurchase[]; payments: readonly CardPayment[]; day: number };
}

// Las tarjetas empiezan en 2000 como pronto (ver CreditCard), así que nada vence antes.
const BEGINNING = new Date(Date.UTC(2000, 0, 1));

export { isBilled, nextPaymentDate } from './billing-cycle';

function cardPayments(card: CreditCard, payments: readonly CardPayment[]): CardPayment[] {
  return payments.filter((p) => p.cardId === card.id);
}

function openPurchases(cardId: string, purchases: readonly CardPurchase[]): CardPurchase[] {
  return purchases.filter((p) => p.cardId === cardId && !p.isClosed);
}

function feesPaid(payments: readonly CardPayment[]): Map<YearMonth, bigint> {
  const paid = new Map<YearMonth, bigint>();
  for (const p of payments) {
    for (const a of p.allocations) if (a.kind === 'FEE') paid.set(a.month, (paid.get(a.month) ?? 0n) + a.amount.amount);
  }
  return paid;
}

/** Cuotas de manejo hasta `to` con lo que falta de cada una (las pagadas por completo no salen). */
export function feesOwed(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], to: Date) {
  const paid = feesPaid(payments);
  return cardFeesDue(card, purchases, BEGINNING, to)
    .map((fee) => ({ ...fee, amount: fee.amount.subtract(Money.of(paid.get(fee.month) ?? 0n, fee.amount.currency)) }))
    .filter((fee) => fee.amount.isPositive());
}

function pendingCapitalOf(schedule: readonly ScheduledInstallment[]): bigint {
  return schedule.reduce((a, r) => a + r.capitalDue.amount - r.capitalPaid.amount, 0n);
}

/** Cuotas ya facturadas (su corte pasó) que vencen hasta la próxima fecha de pago, con lo que falta de cada parte. */
function installmentItems(purchase: CardPurchase, schedule: readonly ScheduledInstallment[], today: number, until: number): DueItem[] {
  const items: DueItem[] = [];
  for (const row of schedule) {
    if (!isBilled(row, today, until)) continue;
    const overdue = row.dueDate.getTime() < today;
    const interest = row.interestDue.subtract(row.interestPaid);
    const capital = row.capitalDue.subtract(row.capitalPaid);
    const base = { purchaseId: purchase.id, number: row.number, dueDate: row.dueDate, overdue };
    if (interest.isPositive()) items.push({ kind: 'INTEREST', ...base, amount: interest });
    if (capital.isPositive()) items.push({ kind: 'CAPITAL', ...base, amount: capital });
  }
  return items;
}

/**
 * La comisión que falta entra en lo debido cuando se factura la cuota 1 original (aunque la compra esté cuadrada
 * con el extracto: la comisión tiene su propia regla); `item` es esa entrada.
 */
function commissionDue(purchase: CardPurchase, cutDay: CutInput | undefined, owed: Money, today: number, until: number) {
  const billed = owed.isPositive() && isBilled(firstInstallmentBilling(purchase, cutDay), today, until);
  const item: DueItem | undefined = billed
    ? { kind: 'COMMISSION', purchaseId: purchase.id, dueDate: purchase.firstDueDate, amount: owed, overdue: purchase.firstDueDate.getTime() < today }
    : undefined;
  return { billed, item };
}

const KIND_RANK: Record<DueItem['kind'], number> = { FEE: 0, COMMISSION: 1, INTEREST: 2, CAPITAL: 3 };

/** Orden del reparto: fecha; en la misma fecha manejo, comisión, interés, capital; luego la compra más antigua, su id y la cuota. */
export function compareDue(purchaseDates: ReadonlyMap<string, number>) {
  return (a: DueItem, b: DueItem): number =>
    a.dueDate.getTime() - b.dueDate.getTime() ||
    KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    (purchaseDates.get(a.purchaseId ?? '') ?? 0) - (purchaseDates.get(b.purchaseId ?? '') ?? 0) ||
    (a.purchaseId ?? a.month ?? '').localeCompare(b.purchaseId ?? b.month ?? '') ||
    (a.number ?? 0) - (b.number ?? 0);
}

/** Estado de una compra abierta a partir de sus cuotas y de la comisión que falta. */
function balanceOf(purchase: CardPurchase, schedule: ScheduledInstallment[], owed: Money, commissionBilled: boolean, today: number, until: number): PurchaseBalance {
  const currency = purchase.amount.currency;
  const advanceRows: AdvanceRow[] = schedule
    .filter((r) => !isBilled(r, today, until))
    .map((r) => ({ ...r, fixedInterest: r.cutDate.getTime() < today ? r.interestDue.subtract(r.interestPaid) : Money.zero(currency) }))
    .filter((r) => r.capitalDue.amount > r.capitalPaid.amount || r.fixedInterest.isPositive());
  return {
    purchase,
    schedule,
    pendingCapital: Money.of(pendingCapitalOf(schedule), currency),
    extraCapacity: Money.of(pendingCapitalOf(advanceRows), currency),
    unbilledInterest: Money.sum(advanceRows.map((r) => r.fixedInterest), currency),
    advanceRows,
    commissionOwed: owed,
    unbilledCommission: commissionBilled ? Money.zero(currency) : owed,
  };
}

/**
 * Lo debido y el estado de cada compra al día `on`, calculando las cuotas de cada compra una sola vez.
 * Quien necesite varias cifras de la misma tarjeta el mismo día lo pide una vez y lo pasa a `maxPayment`,
 * `cardStatement` y `paymentPreview`.
 */
export function cardSnapshot(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): CardSnapshot {
  const today = startOfDayUTC(on).getTime();
  const untilDate = nextPaymentDate(on, card.dueDay);
  const until = untilDate.getTime();
  const own = cardPayments(card, payments);
  const due: DueItem[] = feesOwed(card, purchases, own, untilDate).map((fee) => ({
    kind: 'FEE',
    month: fee.month,
    dueDate: fee.dueDate,
    amount: fee.amount,
    overdue: fee.dueDate.getTime() < today,
  }));
  const open = openPurchases(card.id, purchases);
  const commissions = commissionParts(own);
  const balances = open.map((purchase) => {
    const schedule = purchaseSchedule(purchase, own, card.cuts, on, card.dueDay);
    const owed = commissionLeft(purchase, commissions.get(purchase.id));
    const { billed, item } = commissionDue(purchase, card.cuts, owed, today, until);
    if (item) due.push(item);
    due.push(...installmentItems(purchase, schedule, today, until));
    return balanceOf(purchase, schedule, owed, billed, today, until);
  });
  due.sort(compareDue(new Map(open.map((p) => [p.id, p.purchaseDate.getTime()]))));
  return { due, balances, source: { card, purchases, payments, day: today } };
}

/**
 * El `snapshot` recibido o, si no hay, uno nuevo. Uno de otra tarjeta, otras listas u otro día daría cifras equivocadas
 * sin avisar: es un error de programación, no del usuario, y por eso no es un `DomainValidationError`.
 * Las listas se comparan por referencia, sin recorrerlas: no se deben modificar después de calcular el `snapshot`.
 */
export function snapshotFor(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  snapshot?: CardSnapshot,
): CardSnapshot {
  if (!snapshot) return cardSnapshot(card, purchases, payments, on);
  const { source } = snapshot;
  if (source.card !== card || source.purchases !== purchases || source.payments !== payments || source.day !== startOfDayUTC(on).getTime()) {
    throw new Error('El cardSnapshot se calculó con otra tarjeta, otras compras, otros pagos u otro día.');
  }
  return snapshot;
}

/**
 * Lo que se debe en la tarjeta al día `on`: lo vencido (`dueDate < on`) y lo del periodo actual
 * (hasta la próxima fecha de pago inclusive), ya sin lo pagado, en el orden en que se reparte un pago.
 * Una cuota entra solo cuando su corte ya pasó: antes, su interés aún no está definido.
 * `on` debe ser el día calendario de Colombia (America/Bogota) como fecha UTC a medianoche.
 */
export function cardDue(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): DueItem[] {
  return cardSnapshot(card, purchases, payments, on).due;
}

/** Compras abiertas de la tarjeta con su estado, la comisión que falta y las cuotas que se pueden adelantar. */
export function purchaseBalances(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
): PurchaseBalance[] {
  return cardSnapshot(card, purchases, payments, on).balances;
}

/** Lo que una compra permite pagar además de lo debido: comisión no facturada, interés ya fijado no facturado y capital por adelantar. */
export function beyondDue(b: PurchaseBalance): Money[] {
  return [b.unbilledCommission, b.unbilledInterest, b.extraCapacity];
}

/**
 * Lo más que se puede pagar hoy = lo vencido y del periodo (`cardDue`) + lo que cada compra permite además (`beyondDue`).
 * Equivale a liquidar hoy: capital restante más el interés ya fijado (corte pasado), facturado o no;
 * una cuota aún sin corte no suma interés porque pagarla antes del corte lo deja en cero.
 * `snapshot`: el `cardSnapshot` de estos mismos datos, si ya se tiene; falla si es de otros.
 */
export function maxPayment(
  card: CreditCard,
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  on: Date,
  currency = 'COP',
  snapshot?: CardSnapshot,
): Money {
  const { due: items, balances } = snapshotFor(card, purchases, payments, on, snapshot);
  const due = items.map((i) => i.amount);
  const extra = balances.flatMap(beyondDue);
  return Money.sum([...due, ...extra], due[0]?.currency ?? extra[0]?.currency ?? currency);
}

/**
 * Deuda real de las tarjetas: capital pendiente con los pagos aplicados. Sin pagos es igual a `cardDebt`.
 * Toda compra debe ser de una tarjeta de la lista: sin su corte, el capital pagado no se puede validar.
 * El capital no depende del día de hoy, así que aquí no se pide.
 */
export function cardDebtWithPayments(
  cards: readonly CreditCard[],
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  currency = 'COP',
): Money {
  // El corte cambia el interés de cada cuota y con él la validación de lo pagado: siempre el de la tarjeta.
  const cutDays = new Map(cards.map((c) => [c.id, c.cuts]));
  for (const p of purchases) assertDomain(cutDays.has(p.cardId), `La compra «${p.description}» es de una tarjeta que no está en la lista.`);
  return Money.sum(
    purchases
      .filter((p) => !p.isClosed)
      .map((p) => Money.of(pendingCapitalOf(computeSchedule(p, payments.filter((x) => x.cardId === p.cardId), cutDays.get(p.cardId))), p.amount.currency)),
    purchases[0]?.amount.currency ?? currency,
  );
}

/**
 * Como `cardCommitments`, pero con lo que falta de cada cuota y de cada manejo según los pagos.
 * Lo vencido antes de `from` se fija en `from`. Sin pagos es idéntico a `cardCommitments`.
 */
export function cardCommitmentsWithPayments(
  cards: readonly CreditCard[],
  purchases: readonly CardPurchase[],
  payments: readonly CardPayment[],
  from: Date,
  to: Date,
): Commitment[] {
  const fromDay = startOfDayUTC(from);
  const toTime = startOfDayUTC(to).getTime();
  const clamp = (date: Date): Date => (date.getTime() < fromDay.getTime() ? fromDay : date);
  const cardsById = new Map(
    cards.map((card) => {
      const own = cardPayments(card, payments);
      return [card.id, { card, own, commissions: commissionParts(own) }];
    }),
  );
  const out: Commitment[] = [];

  for (const purchase of purchases) {
    const entry = cardsById.get(purchase.cardId);
    if (!entry || purchase.isClosed) continue;
    const { card, own, commissions } = entry;
    // Se calcula para toda compra abierta: así la validación detecta comisiones pagadas de más.
    const commission = commissionCommitment(purchase, card, commissionLeft(purchase, commissions.get(purchase.id)), clamp, toTime);
    if (commission) out.push(commission);
    const schedule = purchaseSchedule(purchase, own, card.cuts, from, card.dueDay);
    const last = schedule[schedule.length - 1]?.number ?? purchase.installments;
    for (const row of schedule) {
      if (row.dueDate.getTime() > toTime || row.remaining.isZero()) continue;
      const base = { scheduledExpenseId: purchase.id, kind: 'CARD_INSTALLMENT', description: `${purchase.description} (${installmentLabel(purchase, row.number, last)})`, accountId: card.paymentAccountId, amount: row.remaining } as const;
      out.push(cardLine(base, card.id, 'INSTALLMENT', row.dueDate, clamp(row.dueDate), row.interestDue.subtract(row.interestPaid)));
    }
  }

  for (const card of cards) {
    for (const fee of feesOwed(card, purchases, cardsById.get(card.id)!.own, to)) {
      const base = { scheduledExpenseId: card.id, kind: 'CARD_FEE', description: `Manejo ${card.name} (${monthInWords(fee.month)})`, accountId: card.paymentAccountId, amount: fee.amount } as const;
      out.push(cardLine(base, card.id, 'FEE', fee.dueDate, clamp(fee.dueDate), Money.zero(fee.amount.currency)));
    }
  }

  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}
