import {
  CardPurchase,
  CreditCard,
  addDaysUTC,
  firstBreakingPayment,
  type CutInput,
  cutSchedule,
  InterestRate,
  Money,
  TransactionFactory,
  UnknownAccountError,
  beyondDue,
  buildInstallmentPlan,
  billingMonthOf,
  cardDebtWithPayments,
  cardSnapshot,
  cardStatement,
  commissionOwed,
  type Allocation,
  type DueItem,
  type PurchaseBalance,
  createCardPayment,
  maxPayment,
  nextPaymentDate,
  paymentPreview,
  validatePaymentDate,
  type CardPayment,
  type CardStatement,
  type PaymentPreview,
  cardFeesDue,
  firstDueDateFor,
  isMonthKey,
  looksLikeAnnualAsMonthly,
  parseRatePercent,
  planSummary,
  settleOffer,
  type CardFee,
  type Installment,
  type StatementAdjustment,
  uncountedRows,
  type Transaction,
} from '@finanzas/domain';
import {
  addMonthsISO,
  endOfMonthISO,
  formatDueDate,
  formatMonthLong,
  monthName,
  todayISO,
  type ActionResult,
  type AdjustmentFigures,
  type AdjustmentInput,
  type AdjustmentPreviewResult,
  type CardInput,
  type CardPaymentInput,
  type CardPaymentPreview,
  type CardPaymentPreviewInput,
  type CardPaymentPreviewResult,
  type CardPaymentShortcuts,
  CARD_CHANGED,
  type CardStatementView,
  type CardView,
  type CutChangePreviewResult,
  type CutStatementView,
  type MovedFeeView,
  type FeeImpact,
  type PayFeeInput,
  type PayInstallmentInput,
  type PurchaseInput,
  type PurchasePreview,
  type PurchasePreviewResult,
  type PurchaseView,
  type RateBasis,
  type RateCheck,
  type InstallmentView,
  type SettleInput,
} from '@finanzas/ui';
import { LegacyLockedError } from '@/data/idb-ledger-store';
import { latestFeeMonths } from './card-payment-id';
import { CUT_CHANGE_WITH_PAYMENTS } from './cut-change-switch';
import { paymentLines } from './card-payment-lines';
import { INT64_MAX, MAX_CARD_ID, adjustmentFits, MAX_CARD_PAYMENTS, MAX_CARD_PURCHASES, MAX_CREDIT_CARDS, MAX_TEXT } from './limits';
import { AppError, CURRENCY, assertTextLength, isExpected, isoDay, notFound, parseDay, parseMoney, toMessage, writeAction, type ServiceContext } from './support';

/** Categoría de los gastos que no son capital: intereses, comisiones y cuotas de manejo. */
const INTEREST_CATEGORY = 'Intereses y manejo';
const TOO_BIG = 'El monto es demasiado grande.';
const BEGINNING = new Date(Date.UTC(2000, 0, 1));

/** Lo que una compra toma de su tarjeta. */
type CardTerms = Pick<CardView, 'id' | 'dueDay' | 'cutDay' | 'cutHistory' | 'monthlyRatePpm'>;

/** La regla de corte de una tarjeta vista desde la pantalla: con historial, la misma que usan sus cuotas. */
function cutOfTerms(card: Pick<CardView, 'dueDay' | 'cutDay' | 'cutHistory'>): CutInput | undefined {
  if (card.cutDay === null) return undefined;
  const history = card.cutHistory ?? [];
  if (history.length === 0) return card.cutDay;
  return cutSchedule(card.cutDay, history.map((h) => ({ until: parseDay(h.until), cutDay: h.cutDay })), card.dueDay);
}

/** El historial del corte para la pantalla; nada si nunca cambió con pagos. */
function cutHistoryView(card: CreditCard): Pick<CardView, 'cutHistory'> {
  const history = card.cutHistory ?? [];
  return history.length === 0 ? {} : { cutHistory: history.map((h) => ({ until: isoDay(h.until), cutDay: h.cutDay })) };
}

/** Lo ya pactado en una compra: editarla no lo cambia por lo que hoy diga la tarjeta. */
type AgreedTerms = Pick<PurchaseView, 'monthlyRatePpm' | 'purchaseDate' | 'firstDueDate' | 'dueDayAnchor'>;

const NO_FEE_IMPACT: FeeImpact = { lostCount: 0, lostAmount: '0', changedCount: 0 };
const LATE_PURCHASE = 'Esa compra es de un mes con manejo ya pagado, así que no se generó una cuota nueva.';

/** Los pagos y deshacer por compra o por manejo no se mezclan con el pago único de la tarjeta. */
const LEGACY_LOCKED = 'Esta tarjeta ya usa el pago único. Para corregir, usa «Deshacer último pago de la tarjeta».';
const BAD_PAYMENT_ID = 'No pudimos registrar el pago. Cierra el formulario y ábrelo de nuevo.';
const OTHER_VALUES = 'Ya registraste un pago con otros valores. Cierra el formulario y revisa el historial de la tarjeta.';
const NOTHING_TO_UNDO = 'Esta tarjeta no tiene pagos para deshacer.';
const CUT_LOCKED = 'Esta tarjeta ya tiene pagos con el pago único. Para cambiar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».';
const CUT_REMOVAL_LOCKED = 'Esta tarjeta ya tiene pagos con el pago único. Para quitar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».';
/** El corte nuevo descuadraría este pago (y los que siguen): hay que deshacerlos antes. */
const cutBreaksPayment = (payment: CardPayment, today: string): string =>
  `Con el corte nuevo, el pago del ${formatDueDate(isoDay(payment.paidOn), today)} ya no cuadra. Para cambiarlo, primero deshaz los pagos hasta ese con «Deshacer último pago de la tarjeta».`;
/** El id del pago lo crea el cliente; con él, `pt-<id>-<nn>` siempre cabe en un id válido de movimiento. */
const PAYMENT_ID = new RegExp(`^[A-Za-z0-9_-]{1,${MAX_CARD_ID}}$`);
const LOCKED_PURCHASE = 'Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría.';
/** Los pagos por compra del sistema anterior no saben de las cuotas que salen del extracto. */
const ADJUSTED_LEGACY = 'Esta compra está cuadrada con el extracto: sus pagos van con «Pagar tarjeta».';
const ADJUST_CHANGED = 'La tarjeta cambió mientras cuadrabas la compra. Revisa y vuelve a intentarlo.';

/** ¿El pago le repartió plata a las cuotas de la compra? La comisión no cuenta: sigue su propia regla al cuadrar. */
const touchesInstallments = (payment: CardPayment, purchaseId: string): boolean =>
  payment.allocations.some((a) => (a.kind === 'INSTALLMENT' || a.kind === 'EXTRA') && a.purchaseId === purchaseId);

/** El primer pago posterior al ajuste de la compra que le tocó las cuotas; null si no hay (o si no está cuadrada). */
const touchedSinceAdjustment = (purchase: CardPurchase, payments: readonly CardPayment[]): CardPayment | null => {
  const adjustment = purchase.adjustment;
  return (adjustment && payments.find((p) => p.seq > adjustment.afterSeq && touchesInstallments(p, purchase.id))) || null;
};

/**
 * Por qué no se puede volver a cuadrar ni quitar el ajuste: esos pagos se repartieron con las cuotas del ajuste, y otro
 * plan no los entendería. Todo pago hasta `afterSeq` que toca la compra se hizo con el plan original. null si se puede.
 */
function adjustmentLock(purchase: CardPurchase, payments: readonly CardPayment[], today: string, action: string): string | null {
  const touched = touchedSinceAdjustment(purchase, payments);
  if (!touched) return null;
  const when = formatDueDate(isoDay(touched.paidOn), today);
  return `Después de cuadrarla, esta compra recibió pagos de la tarjeta (el primero, el ${when}). Para ${action}, primero deshaz esos pagos con «Deshacer último pago de la tarjeta».`;
}

/** Las compras a las que algún pago de tarjeta les reparte plata. */
const purchasesWithPayments = (payments: readonly CardPayment[]): Set<string> =>
  new Set(payments.flatMap((p) => p.allocations.flatMap((a) => (a.kind === 'FEE' ? [] : [a.purchaseId]))));

/** Con pagos, cerrada o cuadrada con el extracto, una compra solo cambia de descripción y categoría. */
const isLocked = (p: CardPurchase, withPayments: ReadonlySet<string>): boolean =>
  p.paidInstallments > 0 || p.isClosed || p.adjustment !== undefined || withPayments.has(p.id);

const lastSeqOf = (payments: readonly CardPayment[]): number => payments.reduce((max, p) => Math.max(max, p.seq), 0);

/** Con el año entre 2000 y 2100 la fecha se guarda y se recupera siempre igual. */
function parseCardDate(raw: string): Date {
  const date = parseDay(raw);
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) throw new AppError('La fecha debe estar entre el año 2000 y el 2100.');
  return date;
}

const parseCommission = (raw: string): Money => parseMoney(raw, 'La comisión');

/** Arma la compra validando textos, fechas y que todas sus cifras quepan en lo que se guarda. */
function buildPurchase(id: string, input: PurchaseInput, card: CardTerms, existing?: AgreedTerms): CardPurchase {
  assertTextLength('description', input.description);
  assertTextLength('category', input.category);
  const purchaseDate = parseCardDate(input.purchaseDate);
  const firstDueDate = parseCardDate(input.firstDueDate);
  const sameDates = existing && existing.purchaseDate === isoDay(purchaseDate) && existing.firstDueDate === isoDay(firstDueDate);
  const isSuggested = firstDueDateFor(purchaseDate, card.dueDay, cutOfTerms(card)).getTime() === firstDueDate.getTime();
  const purchase = CardPurchase.create({
    id,
    cardId: input.cardId,
    description: input.description,
    category: input.category,
    amount: parseMoney(input.amount),
    commission: input.commission === undefined ? undefined : parseCommission(input.commission),
    installments: input.installments,
    purchaseDate,
    firstDueDate,
    monthlyRatePpm: input.withoutInterest ? 0 : (existing?.monthlyRatePpm || card.monthlyRatePpm),
    paidInstallments: input.paidInstallments ?? 0,
    dueDayAnchor: sameDates ? (existing.dueDayAnchor ?? undefined) : isSuggested ? card.dueDay : undefined,
  });
  if (planSummary(buildInstallmentPlan(purchase)).totalToPay.amount + purchase.commission.amount > INT64_MAX) throw new AppError(TOO_BIG);
  return purchase;
}

function toInstallmentView(i: Installment): InstallmentView {
  return { number: i.number, dueDate: isoDay(i.dueDate), capital: i.capital.amount.toString(), interest: i.interest.amount.toString(), total: i.total.amount.toString() };
}

/** Vista previa de lo que se va a confirmar. Pura: no lee ni escribe nada. */
export function previewPurchase(card: CardTerms, input: PurchaseInput, agreed?: AgreedTerms): PurchasePreviewResult {
  try {
    const purchase = buildPurchase('vista-previa', input, card, agreed);
    const pending = buildInstallmentPlan(purchase).slice(purchase.paidInstallments);
    const sum = (pick: (i: Installment) => Money) => Money.sum(pending.map(pick), CURRENCY);
    const commission = commissionOwed(purchase, []);
    const preview: PurchasePreview = {
      totalCount: purchase.installments,
      remainingCount: pending.length,
      installments: pending.map(toInstallmentView),
      totalInterest: sum((i) => i.interest).amount.toString(),
      commission: commission.amount.toString(),
      settledCommission: purchase.commission.subtract(commission).amount.toString(),
      totalToPay: sum((i) => i.total).add(commission).amount.toString(),
    };
    return { ok: true, preview };
  } catch (e) {
    return { ok: false, error: toMessage(e) };
  }
}

/** Cabe en lo que se guarda: la descripción de un pago nunca debe superar el máximo de texto. */
function fitDescription(base: string, suffix: string): string {
  return `${base.slice(0, MAX_TEXT.description - suffix.length)}${suffix}`;
}

function formatRate(ppm: number): string {
  const whole = Math.floor(ppm / 10_000);
  const fraction = String(ppm % 10_000).padStart(4, '0').replace(/0+$/, '');
  return fraction ? `${whole},${fraction}` : String(whole);
}

function rateOf(input: Pick<CardInput, 'rateBasis' | 'rateText'>): InterestRate | undefined {
  if (!input.rateBasis) return undefined;
  return InterestRate.create({ basis: input.rateBasis, ppm: parseRatePercent(input.rateText ?? '') });
}

function feeOf(input: Pick<CardInput, 'feeKind' | 'feeAmount'>): CardFee {
  if (input.feeKind === 'NONE') return { kind: 'NONE' };
  if (!input.feeAmount) throw new AppError('Escribe cuánto cobra de manejo.');
  return { kind: input.feeKind, amount: parseMoney(input.feeAmount) };
}

/**
 * Cambiar el manejo no cobra de golpe lo que antes no se cobraba: si empieza a cobrarse (o a cobrarse
 * todos los meses), cuenta desde el mes actual.
 */
function nextFeeStart(existing: CreditCard, fee: CardFee, currentMonth: string): string {
  const startsCharging = fee.kind !== 'NONE' && existing.fee.kind === 'NONE';
  const becomesMonthly = fee.kind === 'FIXED_MONTHLY' && existing.fee.kind === 'ON_MOVEMENT';
  return startsCharging || becomesMonthly ? currentMonth : existing.feeStartMonth;
}

function byName(a: CreditCard, b: CreditCard): number {
  return a.name.localeCompare(b.name, 'es');
}

/** ¿Queda algo por pagar de la compra: capital, comisión o interés ya fijado? */
const stillOwes = (p: PurchaseView): boolean => p.next !== null || p.commissionOwed !== '0' || p.interestOwed !== '0';

/** Primero lo que aún se debe, por la próxima fecha; después lo ya terminado. */
function byPendingFirst(a: PurchaseView, b: PurchaseView): number {
  if (stillOwes(a) !== stillOwes(b)) return stillOwes(a) ? -1 : 1;
  return (a.next?.dueDate ?? a.firstDueDate).localeCompare(b.next?.dueDate ?? b.firstDueDate);
}

/** Interés ya facturado que falta de una compra y, de ese, el que ya venció. */
interface BilledInterest {
  total: bigint;
  overdue: bigint;
}
const NO_INTEREST: BilledInterest = { total: 0n, overdue: 0n };

/** El interés facturado de cada compra, por su id. Recorre lo debido una sola vez para toda la tarjeta. */
function billedInterest(due: readonly DueItem[]): Map<string, BilledInterest> {
  const byPurchase = new Map<string, BilledInterest>();
  for (const i of due) {
    if (i.kind !== 'INTEREST' || !i.purchaseId) continue;
    const { total, overdue } = byPurchase.get(i.purchaseId) ?? NO_INTEREST;
    byPurchase.set(i.purchaseId, { total: total + i.amount.amount, overdue: i.overdue ? overdue + i.amount.amount : overdue });
  }
  return byPurchase;
}

/**
 * Vista de una compra según el estado de la tarjeta hoy (`snapshot`); una cerrada ya no está en él.
 * La próxima cuota es la primera con capital por pagar, y las anteriores a ella cuentan como pagadas: el interés
 * que aún puedan deber se cobra aparte, en el extracto.
 */
function toPurchaseView(p: CardPurchase, balance: PurchaseBalance | undefined, billed: BilledInterest, locked: boolean, adjustmentLock: string | null = null): PurchaseView {
  if (!balance) {
    return { ...purchaseFields(p), locked, adjustmentLock, paidCount: p.paidInstallments, installmentCount: p.installments, next: null, commissionOwed: '0', interestOwed: '0', interestOverdue: '0' };
  }
  // En una compra cuadrada, una cuota del extracto solo de intereses no se cuenta, igual que en Inicio y la proyección.
  const schedule = balance.schedule.slice(uncountedRows(p));
  const index = schedule.findIndex((r) => r.capitalDue.greaterThan(r.capitalPaid));
  const row = schedule[index];
  return {
    ...purchaseFields(p),
    locked,
    adjustmentLock,
    paidCount: row ? index : schedule.length,
    installmentCount: schedule.length,
    next: row
      ? {
          number: index + 1,
          dueDate: isoDay(row.dueDate),
          capital: row.capitalDue.subtract(row.capitalPaid).amount.toString(),
        }
      : null,
    commissionOwed: balance.commissionOwed.amount.toString(),
    interestOwed: (billed.total + balance.unbilledInterest.amount).toString(),
    interestOverdue: billed.overdue.toString(),
  };
}

function purchaseFields(p: CardPurchase): Omit<PurchaseView, 'next' | 'locked' | 'adjustmentLock' | 'paidCount' | 'installmentCount' | 'commissionOwed' | 'interestOwed' | 'interestOverdue'> {
  return {
    id: p.id,
    cardId: p.cardId,
    description: p.description,
    category: p.category ?? null,
    amount: p.amount.amount.toString(),
    commission: p.commission.amount.toString(),
    installments: p.installments,
    paidInstallments: p.paidInstallments,
    purchaseDate: isoDay(p.purchaseDate),
    firstDueDate: isoDay(p.firstDueDate),
    monthlyRatePpm: p.monthlyRatePpm,
    closedOn: p.closedOn ? isoDay(p.closedOn) : null,
    dueDayAnchor: p.dueDayAnchor ?? null,
    adjustedOn: p.adjustment ? isoDay(p.adjustment.madeOn) : null,
  };
}

/** Lo que una compra suma hoy al pago mínimo (lo debido a su nombre) y a la deuda (su capital pendiente). */
function figuresOf(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], purchaseId: string, today: Date): AdjustmentFigures {
  const { due, balances } = cardSnapshot(card, purchases, payments, today);
  const minimum = Money.sum(due.filter((i) => i.purchaseId === purchaseId).map((i) => i.amount), CURRENCY);
  const debt = balances.find((b) => b.purchase.id === purchaseId)?.pendingCapital ?? Money.zero(CURRENCY);
  return { minimum: minimum.amount.toString(), debt: debt.amount.toString() };
}

/** Todo lo que puede llegar a cobrar una compra cuadrada debe caber en lo que se guarda. */
function assertAdjustmentFits(purchase: CardPurchase): void {
  if (!adjustmentFits(purchase)) throw new AppError(TOO_BIG);
}

/** Cuotas de manejo hasta `horizon` con lo que aún falta de cada una (lo pagado con pagos únicos se descuenta). */
function feesStillOwed(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], horizon: Date): CardView['pendingFees'] {
  const paid = new Map<string, bigint>();
  for (const p of payments) for (const a of p.allocations) if (a.kind === 'FEE') paid.set(a.month, (paid.get(a.month) ?? 0n) + a.amount.amount);
  return cardFeesDue(card, purchases, BEGINNING, horizon)
    .map((f) => ({ month: f.month, dueDate: isoDay(f.dueDate), amount: (f.amount.amount - (paid.get(f.month) ?? 0n)).toString() }))
    .filter((f) => BigInt(f.amount) > 0n);
}

/** Lo del periodo (aún no vencido) que el pago no cubre, y la fecha de lo primero que queda sin cubrir. */
function dueSoonAfter(due: readonly DueItem[], afterOverdue: bigint): CardPaymentPreview['dueSoon'] {
  let rest = afterOverdue;
  let left = 0n;
  let date: Date | null = null;
  for (const item of due.filter((i) => !i.overdue)) {
    const covered = item.amount.amount < rest ? item.amount.amount : rest;
    rest -= covered;
    if (covered < item.amount.amount) {
      left += item.amount.amount - covered;
      date ??= item.dueDate;
    }
  }
  return date ? { amount: left.toString(), dueDate: isoDay(date) } : null;
}

/** Todo lo que cada compra debe hoy: lo debido más lo que se puede pagar por adelantado (capital, interés ya fijado y comisión). */
function owedByPurchase(due: readonly DueItem[], balances: readonly PurchaseBalance[]): Map<string, bigint> {
  return new Map(
    balances.map((b) => {
      const parts = [...due.filter((i) => i.purchaseId === b.purchase.id).map((i) => i.amount), ...beyondDue(b)];
      return [b.purchase.id, Money.sum(parts, CURRENCY).amount];
    }),
  );
}

/** Firma estable de un reparto: si cambia algo de lo que se mostró, cambia la firma. */
function signatureOf(total: Money, paidOn: Date, allocations: readonly Allocation[]): string {
  const parts = allocations.map((a) => {
    if (a.kind === 'FEE') return `F:${a.month}:${a.amount.amount}`;
    if (a.kind === 'COMMISSION') return `C:${a.purchaseId}:${a.amount.amount}`;
    if (a.kind === 'EXTRA') return `E:${a.purchaseId}:${a.capital.amount}`;
    return `I:${a.purchaseId}:${a.number}:${a.interest.amount}:${a.capital.amount}`;
  });
  return [total.amount.toString(), isoDay(paidOn), ...parts].join('|');
}

/** El extracto del dominio como lo pide la pantalla: fechas 'YYYY-MM-DD' y dinero como texto entero. */
function toStatementView(s: CardStatement): CardStatementView {
  return {
    dueDate: isoDay(s.dueDate),
    period: s.period && { from: isoDay(s.period.from), to: isoDay(s.period.to), closed: s.period.closed },
    installments: s.installments.amount.toString(),
    interest: s.interest.amount.toString(),
    fees: s.fees.amount.toString(),
    commissions: s.commissions.amount.toString(),
    advance: s.advance.amount.toString(),
    minimumPayment: s.minimumPayment.amount.toString(),
    totalPayment: s.totalPayment.amount.toString(),
  };
}

const agreedOf = (p: CardPurchase): AgreedTerms => ({
  monthlyRatePpm: p.monthlyRatePpm,
  purchaseDate: isoDay(p.purchaseDate),
  firstDueDate: isoDay(p.firstDueDate),
  dueDayAnchor: p.dueDayAnchor ?? null,
});

/** El mes anterior a `month` ('YYYY-MM'). */
function previousMonth(month: string): string {
  return addMonthsISO(`${month}-01`, -1).slice(0, 7);
}


/** El próximo extracto que aún no ha cortado (corta hoy o después), visto el día siguiente a su corte, sin más pagos. */
function nextStatementOf(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], today: Date): CutStatementView {
  const on = addDaysUTC(card.cuts!.cutOnOrAfter(today), 1);
  const s = cardStatement(card, purchases, payments, on, CURRENCY);
  return { from: isoDay(s.period!.from), to: isoDay(s.period!.to), dueDate: isoDay(s.dueDate), minimumPayment: s.minimumPayment.amount.toString() };
}

/** Cuotas de manejo del próximo año que siguen existiendo pero cambian de fecha con el corte nuevo. */
function movedFees(before: CreditCard, after: CreditCard, purchases: readonly CardPurchase[], today: Date): MovedFeeView[] {
  const until = parseDay(addMonthsISO(isoDay(today), 12));
  const next = new Map(cardFeesDue(after, purchases, today, until).map((f) => [f.month, isoDay(f.dueDate)]));
  return cardFeesDue(before, purchases, today, until).flatMap((fee) => {
    const to = next.get(fee.month);
    const from = isoDay(fee.dueDate);
    return to !== undefined && to !== from ? [{ month: fee.month, from, to }] : [];
  });
}

/** Fin del mes siguiente: hasta ahí se listan las cuotas de manejo pendientes. */
function feeHorizon(today: string): Date {
  return parseDay(endOfMonthISO(addMonthsISO(today, 1)));
}

export class CardService {
  constructor(
    private readonly ctx: ServiceContext,
    /** Si se puede cambiar el corte de una tarjeta con pagos (ver `cut-change-switch.ts`). */
    private readonly options: { cutChangeWithPayments: boolean } = { cutChangeWithPayments: CUT_CHANGE_WITH_PAYMENTS },
  ) {}

  async list(): Promise<CardView[]> {
    const [cards, purchases, feeIds, payments] = await Promise.all([
      this.ctx.cards.findAll(),
      this.ctx.purchases.findAll(),
      this.ctx.ledger.feePaymentIds(),
      this.ctx.cardPayments.findAll(),
    ]);
    const todayText = todayISO(this.ctx.now());
    const horizon = feeHorizon(todayText);
    const lastPaid = latestFeeMonths(feeIds);
    return [...cards].sort(byName).map((card) => this.toCardView(card, purchases, payments, parseDay(todayText), horizon, lastPaid.get(card.id) ?? null));
  }

  private toCardView(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], today: Date, horizon: Date, lastPaidFeeMonth: string | null): CardView {
    const own = purchases.filter((p) => p.cardId === card.id);
    const ownPayments = payments.filter((p) => p.cardId === card.id).sort((a, b) => a.seq - b.seq);
    const last = ownPayments[ownPayments.length - 1];
    const snapshot = cardSnapshot(card, own, ownPayments, today);
    const balances = new Map(snapshot.balances.map((b) => [b.purchase.id, b]));
    const interest = billedInterest(snapshot.due);
    const withPayments = purchasesWithPayments(ownPayments);
    const todayText = isoDay(today);
    const lockOf = (p: CardPurchase) => adjustmentLock(p, ownPayments, todayText, 'volver a cuadrarla o quitar el ajuste');
    const views = own.map((p) => toPurchaseView(p, balances.get(p.id), interest.get(p.id) ?? NO_INTEREST, isLocked(p, withPayments), lockOf(p))).sort(byPendingFirst);
    const overdue = snapshot.due.filter((i) => i.overdue);
    const statement = cardStatement(card, own, ownPayments, today, CURRENCY, snapshot);
    const payable = statement.totalPayment.isPositive(); // El pago total del extracto es `maxPayment`.
    return {
      id: card.id,
      name: card.name,
      dueDay: card.dueDay,
      cutDay: card.cutDay ?? null,
      ...cutHistoryView(card),
      paymentAccountId: card.paymentAccountId,
      feeKind: card.fee.kind,
      feeAmount: card.fee.kind === 'NONE' ? null : card.fee.amount.amount.toString(),
      rateBasis: card.rate?.basis ?? null,
      rateText: card.rate ? formatRate(card.rate.ppm) : null,
      monthlyRatePpm: card.rate?.monthlyPpm ?? 0,
      chargesInterest: !!card.rate,
      debt: cardDebtWithPayments([card], own, payments, CURRENCY).amount.toString(),
      purchases: views,
      pendingFees: feesStillOwed(card, purchases, ownPayments, horizon),
      lastPaidFeeMonth,
      overdue: Money.sum(overdue.map((i) => i.amount), CURRENCY).amount.toString(),
      lastCardPayment: last ? { id: last.id, total: last.total.amount.toString(), paidOn: isoDay(last.paidOn) } : null,
      payable,
      statement: payable ? toStatementView(statement) : null,
      nextDueDate: isoDay(nextPaymentDate(today, card.dueDay)),
    };
  }

  /** Para Inicio: capital pendiente en todas las tarjetas, con los pagos aplicados. Es informativo: no se resta del Saldo Real. */
  async debtSummary(): Promise<{ hasCards: boolean; debt: string }> {
    const [cards, purchases, payments] = await Promise.all([this.ctx.cards.findAll(), this.ctx.purchases.findAll(), this.ctx.cardPayments.findAll()]);
    return { hasCards: cards.length > 0, debt: cardDebtWithPayments(cards, purchases, payments, CURRENCY).amount.toString() };
  }

  /** Revisa la tasa mientras se escribe: lo que la bloquea y lo que solo merece una advertencia. */
  checkRate(text: string, basis: RateBasis): RateCheck {
    try {
      const rate = InterestRate.create({ basis, ppm: parseRatePercent(text) });
      return looksLikeAnnualAsMonthly(rate) ? { warning: true } : {};
    } catch (e) {
      return { error: toMessage(e) };
    }
  }

  suggestFirstDueDate(card: Pick<CardView, 'dueDay' | 'cutDay' | 'cutHistory'>, purchaseDate: string): string | null {
    if (!purchaseDate) return null;
    try {
      return isoDay(firstDueDateFor(parseDay(purchaseDate), card.dueDay, cutOfTerms(card)));
    } catch {
      return null;
    }
  }

  previewPurchase(card: CardTerms, input: PurchaseInput, agreed?: AgreedTerms): PurchasePreviewResult {
    return previewPurchase(card, input, agreed);
  }

  /** Qué cuotas de manejo sin pagar se perderían o cambiarían al guardar estos datos de la tarjeta. */
  async cardChangeImpact(cardId: string, input: CardInput): Promise<FeeImpact> {
    const existing = await this.ctx.cards.findById(cardId);
    if (!existing) return NO_FEE_IMPACT;
    let after: CreditCard;
    try {
      after = this.buildCard(cardId, input, nextFeeStart(existing, feeOf(input), this.currentMonth(input.cutDay)), existing.feesSettledThrough);
    } catch {
      return NO_FEE_IMPACT; // Datos inválidos: los rechaza el guardado, con su propio mensaje.
    }
    const purchases = await this.ctx.purchases.findByCard(cardId);
    return this.compareFees(existing, purchases, after, purchases);
  }

  /**
   * Antes de cambiar el día de corte de una tarjeta con pagos: el próximo extracto con el corte de hoy y con el nuevo,
   * cuánto cambia su pago mínimo y qué cuotas de manejo se mueven. `preview` null si el corte no cambia o no hay pagos.
   * Si el cambio no se puede guardar, devuelve el mismo mensaje que daría guardar.
   */
  async cutChangePreview(cardId: string, input: CardInput): Promise<CutChangePreviewResult> {
    try {
      const existing = await this.requireCard(cardId);
      const edited = this.buildCard(cardId, input, existing.feeStartMonth, existing.feesSettledThrough);
      if (!this.options.cutChangeWithPayments || edited.cutDay === existing.cutDay || (await this.ctx.cardPayments.countByCard(cardId)) === 0) return { ok: true, preview: null };
      const after = await this.withCutHistory(existing, edited);
      const before = CreditCard.create({ ...after.toProps(), cutDay: existing.cutDay, cutHistory: existing.cutHistory });
      const [purchases, payments] = await Promise.all([this.ctx.purchases.findByCard(cardId), this.ctx.cardPayments.findByCard(cardId)]);
      const today = this.today();
      const old = nextStatementOf(before, purchases, payments, today);
      const next = nextStatementOf(after, purchases, payments, today);
      return {
        ok: true,
        preview: {
          before: old,
          after: next,
          minimumChange: (BigInt(next.minimumPayment) - BigInt(old.minimumPayment)).toString(),
          movedFees: movedFees(before, after, purchases, today),
          feeImpact: this.compareFees(before, purchases, after, purchases, true),
        },
      };
    } catch (e) {
      if (isExpected(e)) return { ok: false, error: toMessage(e) };
      throw e;
    }
  }

  /**
   * La tarjeta editada con su historial de corte. Con pagos, un corte distinto rige desde hoy (lo ya cortado conserva
   * el viejo) y solo si todos los pagos siguen cuadrando; quitarle o ponerle el corte no se puede.
   */
  private async withCutHistory(existing: CreditCard, edited: CreditCard): Promise<CreditCard> {
    const keep = (): CreditCard => CreditCard.create({ ...edited.toProps(), cutHistory: edited.cutDay === undefined ? [] : existing.cutHistory });
    if (edited.cutDay === existing.cutDay) return keep();
    const payments = await this.ctx.cardPayments.findByCard(existing.id);
    // Sin pagos no hay nada que proteger: el corte nuevo rige para todo, también lo de antes.
    if (payments.length === 0) return CreditCard.create({ ...edited.toProps(), cutHistory: [] });
    // Apagado: como antes, el corte de una tarjeta con pagos no se cambia (pero su historial se conserva).
    if (!this.options.cutChangeWithPayments) throw new AppError(CUT_LOCKED);
    if (edited.cutDay === undefined) throw new AppError(CUT_REMOVAL_LOCKED);
    if (existing.cutDay === undefined) throw new AppError(CUT_LOCKED);
    const today = this.today();
    const changed = CreditCard.create({ ...edited.toProps(), cutDay: existing.cutDay, cutHistory: existing.cutHistory }).withCutDay(edited.cutDay, today);
    const breaking = firstBreakingPayment(changed, await this.ctx.purchases.findByCard(existing.id), payments, today);
    if (breaking) throw new AppError(cutBreaksPayment(breaking, isoDay(today)));
    return changed;
  }

  /** Qué cuotas de manejo sin pagar se perderían al borrar esta compra. */
  purchaseRemovalImpact(purchaseId: string): Promise<FeeImpact> {
    return this.purchaseImpact(purchaseId, () => null);
  }

  /** Qué cuotas de manejo sin pagar se perderían si la compra pasa a tener estos datos. */
  purchaseChangeImpact(purchaseId: string, input: PurchaseInput): Promise<FeeImpact> {
    return this.purchaseImpact(purchaseId, (p) => CardPurchase.create({ ...p.toProps(), purchaseDate: parseCardDate(input.purchaseDate), firstDueDate: parseCardDate(input.firstDueDate) }));
  }

  private async purchaseImpact(purchaseId: string, change: (p: CardPurchase) => CardPurchase | null): Promise<FeeImpact> {
    const purchase = await this.ctx.purchases.findById(purchaseId);
    const card = purchase && (await this.ctx.cards.findById(purchase.cardId));
    if (!purchase || !card) return NO_FEE_IMPACT;
    let changed: CardPurchase | null;
    try {
      changed = change(purchase);
    } catch {
      return NO_FEE_IMPACT;
    }
    const all = await this.ctx.purchases.findByCard(card.id);
    const after = all.filter((p) => p.id !== purchaseId).concat(changed ?? []);
    return this.compareFees(card, all, card, after);
  }

  /**
   * Qué cuotas de manejo se pierden, cambian, se mueven o aparecen hasta el horizonte. `sameMonths`: en el cambio de
   * corte con pagos (`withCutHistory`) un mes que cruza el horizonte solo cambió de fecha, así que se compara hasta el
   * último mes que alcanzan las dos listas. Con manejo fijo eso es exacto; con manejo por movimiento, un mes que quede
   * sin compras justo en el borde podría no avisarse.
   */
  private compareFees(before: CreditCard, beforePurchases: readonly CardPurchase[], after: CreditCard, afterPurchases: readonly CardPurchase[], sameMonths = false): FeeImpact {
    const horizon = feeHorizon(todayISO(this.ctx.now()));
    const next = new Map(cardFeesDue(after, afterPurchases, BEGINNING, horizon).map((f) => [f.month, { amount: f.amount.amount, dueDate: isoDay(f.dueDate) }]));
    const cutChanged = before.cutDay !== after.cutDay;
    const previous = cardFeesDue(before, beforePurchases, BEGINNING, horizon);
    // Se compara solo hasta el último mes que ambas listas alcanzan.
    const reach = (months: Iterable<string>) => [...months].reduce((last, m) => (m > last ? m : last), '');
    const lastAfter = sameMonths ? reach(next.keys()) : '9999-12';
    const lastBefore = sameMonths ? reach(previous.map((f) => f.month)) : '9999-12';
    let lostCount = 0;
    let lostAmount = 0n;
    let changedCount = 0;
    let movedCount = 0;
    const seen = new Set<string>();
    for (const fee of previous) {
      seen.add(fee.month);
      const upcoming = next.get(fee.month);
      if (upcoming === undefined) {
        if (fee.month > lastAfter) continue;
        lostCount += 1;
        lostAmount += fee.amount.amount;
      } else if (upcoming.amount !== fee.amount.amount) changedCount += 1;
      else if (cutChanged && upcoming.dueDate !== isoDay(fee.dueDate)) movedCount += 1;
    }
    const impact: FeeImpact = { lostCount, lostAmount: lostAmount.toString(), changedCount };
    if (!cutChanged) return impact;
    let newCount = 0;
    let newAmount = 0n;
    for (const [month, upcoming] of next) {
      if (seen.has(month) || month > lastBefore) continue;
      newCount += 1;
      newAmount += upcoming.amount;
    }
    if (movedCount > 0) impact.movedCount = movedCount;
    if (newCount > 0) {
      impact.newCount = newCount;
      impact.newAmount = newAmount.toString();
    }
    return impact;
  }

  /** El mes de facturación abierto hoy: el calendario sin corte; con corte, el ciclo que aún no ha cerrado. */
  private currentMonth(cutDay?: CutInput): string {
    return billingMonthOf(parseDay(todayISO(this.ctx.now())), cutDay);
  }

  /** Una compra nueva en un mes ya cerrado no genera manejo (solo aplica si cobra por movimiento y ese mes no tenía compras). */
  private latePurchaseNotice(card: CreditCard, others: readonly CardPurchase[], purchase: CardPurchase): string | undefined {
    if (card.fee.kind !== 'ON_MOVEMENT' || card.feesSettledThrough === undefined) return undefined;
    const month = billingMonthOf(purchase.purchaseDate, card.cuts);
    if (month > card.feesSettledThrough || month < card.feeStartMonth) return undefined;
    return others.some((p) => billingMonthOf(p.purchaseDate, card.cuts) === month) ? undefined : LATE_PURCHASE;
  }

  createCard(input: CardInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      if ((await this.ctx.cards.findAll()).length >= MAX_CREDIT_CARDS) throw new AppError(`Llegaste al máximo de ${MAX_CREDIT_CARDS} tarjetas.`);
      const card = this.buildCard(this.ctx.newId(), input, this.currentMonth(input.cutDay));
      await this.assertAccount(input.paymentAccountId);
      await this.ctx.cards.save(card);
    });
  }

  /** Conserva lo ya pagado; la tasa nueva solo aplica a las compras que vengan después. */
  updateCard(id: string, input: CardInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const existing = await this.requireCard(id);
      // El corte fija el interés de cada cuota: con pagos, el nuevo rige desde hoy y lo ya cortado conserva el viejo.
      const draft = await this.withCutHistory(existing, this.buildCard(id, input, existing.feeStartMonth, existing.feesSettledThrough));
      const card = CreditCard.create({ ...draft.toProps(), feeStartMonth: nextFeeStart(existing, feeOf(input), this.currentMonth(draft.cuts)) });
      await this.assertAccount(input.paymentAccountId);
      await this.ctx.cards.save(card);
    });
  }

  /** Borra la tarjeta, sus compras y sus pagos únicos; los movimientos reales quedan en el historial. */
  removeCard(id: string): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      await this.requireCard(id);
      await this.ctx.ledger.deleteCard(id);
    });
  }

  addPurchase(input: PurchaseInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      if ((await this.ctx.purchases.findAll()).length >= MAX_CARD_PURCHASES) {
        throw new AppError(`Llegaste al máximo de ${MAX_CARD_PURCHASES.toLocaleString('es-CO')} compras con tarjeta.`);
      }
      const card = await this.requireCard(input.cardId);
      const purchase = buildPurchase(this.ctx.newId(), input, this.termsOf(card));
      const others = await this.ctx.purchases.findByCard(card.id);
      await this.ctx.purchases.save(purchase);
      return this.latePurchaseNotice(card, others, purchase);
    });
  }

  /** Con cuotas pagadas o la compra cerrada, solo cambian la descripción y la categoría. */
  updatePurchase(id: string, input: PurchaseInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const existing = await this.requirePurchase(id);
      if (input.cardId !== existing.cardId) throw new AppError('Una compra no se puede pasar a otra tarjeta.');
      if (isLocked(existing, purchasesWithPayments(await this.ctx.cardPayments.findByCard(existing.cardId)))) {
        this.assertLockedFieldsUnchanged(existing, input);
        assertTextLength('description', input.description);
        assertTextLength('category', input.category);
        await this.ctx.purchases.save(CardPurchase.create({ ...existing.toProps(), description: input.description, category: input.category }));
        return;
      }
      const card = await this.requireCard(existing.cardId);
      // Sin comisión en la petición se conserva la actual; '0' la quita.
      const commission = input.commission ?? existing.commission.amount.toString();
      const purchase = buildPurchase(id, { ...input, commission }, this.termsOf(card), agreedOf(existing));
      const others = (await this.ctx.purchases.findByCard(card.id)).filter((p) => p.id !== id);
      await this.ctx.purchases.save(purchase);
      return billingMonthOf(purchase.purchaseDate, card.cuts) === billingMonthOf(existing.purchaseDate, card.cuts) ? undefined : this.latePurchaseNotice(card, others, purchase);
    });
  }

  /** Borra la deuda restante; los pagos reales que ya se hicieron quedan. */
  removePurchase(id: string): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      await this.requirePurchase(id);
      await this.ctx.purchases.delete(id);
    });
  }

  /** Paga la siguiente cuota, en orden, en una sola escritura. */
  payInstallment(purchaseId: string, input: PayInstallmentInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const purchase = await this.requirePurchase(purchaseId);
      if (purchase.adjustment) throw new AppError(ADJUSTED_LEGACY);
      await this.assertLegacyAllowed(purchase.cardId);
      if (purchase.isClosed) throw new AppError('Esta compra ya está liquidada.');
      await this.assertNoCommissionOwed(purchase);
      if (purchase.paidInstallments >= purchase.installments) {
        if (input.installment !== undefined && input.installment <= purchase.paidInstallments) return;
        throw new AppError('Esta compra ya está pagada.');
      }
      const number = purchase.paidInstallments + 1;
      if (input.installment !== undefined && input.installment < number) return; // Segundo toque de una cuota ya pagada.
      if (input.installment !== undefined && input.installment > number) throw new AppError('Esa cuota todavía no es la siguiente. Revisa la lista.');

      const plan = buildInstallmentPlan(purchase)[number - 1]!;
      const interest = input.interest === undefined ? plan.interest : this.parseInterest(input.interest);
      const paidOn = parseCardDate(input.paidOn);
      if (paidOn.getTime() < purchase.purchaseDate.getTime()) throw new AppError('El pago no puede ser anterior a la compra.');
      await this.assertAccount(input.fromAccountId);
      const suffix = ` (cuota ${number}/${purchase.installments})`;
      const put = this.payments(purchase, input.fromAccountId, paidOn, {
        capitalId: `cp-${purchase.id}-${number}`,
        capital: plan.capital,
        capitalDescription: fitDescription(purchase.description, suffix),
        interestId: `ci-${purchase.id}-${number}`,
        interest,
        interestDescription: fitDescription(`Intereses ${purchase.description}`, suffix),
      });
      await this.legacyWrite(() => this.ctx.ledger.writeCardPayment(purchase, purchase.markPaid(number), put));
    });
  }

  /** Deshace la última cuota pagada: borra sus movimientos y resta una, en una sola escritura. */
  undoLastPayment(purchaseId: string, input: { installment?: number } = {}): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const purchase = await this.requirePurchase(purchaseId);
      if (purchase.adjustment) throw new AppError(ADJUSTED_LEGACY);
      await this.assertLegacyAllowed(purchase.cardId);
      if (purchase.isClosed) throw new AppError('Esta compra ya está liquidada, así que no se puede deshacer el pago.');
      if (input.installment !== undefined && input.installment !== purchase.paidInstallments) return; // Segundo toque.
      if (purchase.paidInstallments === 0) throw new AppError('Esta compra no tiene pagos para deshacer.');
      const number = purchase.paidInstallments;
      await this.legacyWrite(() => this.ctx.ledger.writeCardPayment(purchase, purchase.undoLastPayment(), [], [`cp-${purchase.id}-${number}`, `ci-${purchase.id}-${number}`]));
    });
  }

  /** Paga el capital restante más solo el interés de la próxima cuota, y cierra la compra. */
  settle(purchaseId: string, input: SettleInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const purchase = await this.requirePurchase(purchaseId);
      if (purchase.adjustment) throw new AppError(ADJUSTED_LEGACY);
      await this.assertLegacyAllowed(purchase.cardId);
      if (purchase.isClosed) throw new AppError('Esta compra ya está liquidada.');
      await this.assertNoCommissionOwed(purchase);
      if (purchase.paidInstallments >= purchase.installments) throw new AppError('Esta compra ya está pagada.');
      const paidOn = parseCardDate(input.paidOn);
      await this.assertAccount(input.fromAccountId);
      const offer = settleOffer(purchase);
      const put = this.payments(purchase, input.fromAccountId, paidOn, {
        capitalId: `cp-${purchase.id}-liq`,
        capital: offer.capital,
        capitalDescription: fitDescription(`Liquidación ${purchase.description}`, ''),
        interestId: `ci-${purchase.id}-liq`,
        interest: offer.interest,
        interestDescription: fitDescription(`Intereses liquidación ${purchase.description}`, ''),
      });
      await this.legacyWrite(() => this.ctx.ledger.writeCardPayment(purchase, purchase.close(paidOn), put));
    });
  }

  /** Paga la cuota de manejo de un mes, en orden, y marca el mes como pagado en una sola escritura. */
  payFee(cardId: string, month: string, input: PayFeeInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const card = await this.requireCard(cardId);
      await this.assertLegacyAllowed(card.id);
      const notPending = new AppError('Esa cuota de manejo no está pendiente.');
      if (!isMonthKey(month) || card.fee.kind === 'NONE') throw notPending;
      if (card.feesSettledThrough !== undefined && month <= card.feesSettledThrough) return; // Segundo toque.
      const purchases = await this.ctx.purchases.findByCard(card.id);
      const pending = cardFeesDue(card, purchases, BEGINNING, feeHorizon(`${month}-01`));
      if (!pending.some((f) => f.month === month)) throw notPending;
      if (pending[0]!.month !== month) throw new AppError(`Paga primero la cuota de manejo de ${monthName(pending[0]!.month)}.`);

      const amount = input.amount === undefined ? pending[0]!.amount : parseMoney(input.amount);
      if (!amount.isPositive()) throw new AppError('El valor del manejo debe ser mayor que cero.');
      const paidOn = parseCardDate(input.paidOn);
      await this.assertAccount(input.fromAccountId);
      const payment = TransactionFactory.create({
        id: `cf-${card.id}-${month}`,
        type: 'EXPENSE',
        accountId: input.fromAccountId,
        amount,
        date: paidOn,
        description: fitDescription(`Manejo ${card.name}`, ` (${formatMonthLong(month)})`),
        category: INTEREST_CATEGORY,
      });
      await this.legacyWrite(() => this.ctx.ledger.writeFeePayment(card, CreditCard.create({ ...card.toProps(), feesSettledThrough: month }), payment));
    });
  }

  /**
   * Deshace el último pago de manejo que realmente se hizo. El marcador solo dice "hasta qué mes va lo
   * saldado", así que se deja en el mes justo anterior al deshecho: todo lo de antes sigue saldado y solo
   * esa cuota vuelve a quedar pendiente, aunque el mes anterior no haya tenido cobro.
   */
  undoLastFee(cardId: string, input: { month?: string } = {}): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const card = await this.requireCard(cardId);
      await this.assertLegacyAllowed(card.id);
      const latest = latestFeeMonths(await this.ctx.ledger.feePaymentIds()).get(card.id);
      if (input.month !== undefined && input.month !== latest) return; // Segundo toque.
      if (latest === undefined) throw new AppError('Esta tarjeta no tiene pagos de manejo para deshacer.');
      const previous = previousMonth(latest);
      const feesSettledThrough = previous >= card.feeStartMonth ? previous : undefined;
      await this.legacyWrite(() => this.ctx.ledger.writeFeeUndo(card, CreditCard.create({ ...card.toProps(), feesSettledThrough }), `cf-${card.id}-${latest}`));
    });
  }

  /** Desglose de un pago único a la tarjeta, al día del pago (calendario de Colombia). No escribe nada. */
  async previewCardPayment(cardId: string, input: CardPaymentPreviewInput): Promise<CardPaymentPreviewResult> {
    try {
      const card = await this.requireCard(cardId);
      const [purchases, payments] = await this.cardState(card.id);
      const { amount, paidOn, preview, snapshot } = this.planPayment(card, purchases, payments, input);
      const names = new Map(purchases.map((p) => [p.id, p.description]));
      const { due, balances } = snapshot;
      const overdue = due.filter((i) => i.overdue).reduce((sum, i) => sum + i.amount.amount, 0n);
      const view: CardPaymentPreview = {
        total: amount.amount.toString(),
        max: maxPayment(card, purchases, payments, paidOn, CURRENCY, snapshot).amount.toString(),
        fees: preview.fees.map((f) => ({ month: f.month, amount: f.amount.amount.toString() })),
        ...paymentLines(preview.purchases, owedByPurchase(due, balances), names),
        // Lo vencido se reparte antes que todo lo demás: lo que el pago no alcanza a cubrir sigue vencido.
        pending: (overdue > amount.amount ? overdue - amount.amount : 0n).toString(),
        dueSoon: dueSoonAfter(due, amount.amount > overdue ? amount.amount - overdue : 0n),
        signature: signatureOf(amount, paidOn, preview.allocations),
      };
      return { ok: true, preview: view };
    } catch (e) {
      return { ok: false, error: toMessage(e) };
    }
  }

  /**
   * Pago único a la tarjeta: reparte el valor como el banco (lo vencido, lo del periodo, el pago siguiente y lo que baja
   * las cuotas que siguen, con «bajar la cuota») y guarda el pago con sus movimientos en una sola escritura. Repetir el mismo `paymentId` no registra nada más.
   */
  payCard(cardId: string, input: CardPaymentInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const card = await this.requireCard(cardId);
      if (typeof input.paymentId !== 'string' || !PAYMENT_ID.test(input.paymentId)) throw new AppError(BAD_PAYMENT_ID);
      const existing = await this.ctx.cardPayments.findById(input.paymentId);
      if (existing) {
        // Segundo toque: si es el mismo pago no se hace nada; si trae otros valores, se avisa.
        const same =
          existing.cardId === card.id &&
          existing.total.amount.toString() === String(input.amount).trim() &&
          isoDay(existing.paidOn) === input.paidOn &&
          existing.fromAccountId === input.fromAccountId &&
          (input.expected === undefined || input.expected === signatureOf(existing.total, existing.paidOn, existing.allocations));
        if (!same) throw new AppError(OTHER_VALUES);
        return;
      }
      if ((await this.ctx.cardPayments.count()) >= MAX_CARD_PAYMENTS) {
        throw new AppError(`Llegaste al máximo de ${MAX_CARD_PAYMENTS.toLocaleString('es-CO')} pagos de tarjeta.`);
      }
      const [purchases, payments] = await this.cardState(card.id);
      const { amount, paidOn, preview } = this.planPayment(card, purchases, payments, input);
      // Lo que se guarda tiene que ser exactamente el desglose que se mostró.
      if (input.expected !== undefined && input.expected !== signatureOf(amount, paidOn, preview.allocations)) throw new AppError(CARD_CHANGED);
      await this.assertAccount(input.fromAccountId);
      const movements = this.cardPaymentMovements(card, purchases, preview, input.paymentId, input.fromAccountId, paidOn);
      const lastSeq = lastSeqOf(payments);
      const payment = createCardPayment({
        id: input.paymentId,
        cardId: card.id,
        seq: lastSeq + 1,
        paidOn,
        fromAccountId: input.fromAccountId,
        total: amount,
        ...(preview.extraMode ? { extraMode: preview.extraMode } : {}),
        allocations: preview.allocations,
        transactionIds: movements.map((t) => t.id),
      });
      if ((await this.ctx.ledger.writeCardPaymentEvent(lastSeq, payment, movements, purchases)) === 'changed') throw new AppError(CARD_CHANGED);
    });
  }

  /** Atajos del formulario: el pago mínimo y el pago total del extracto al día del pago. */
  async paymentShortcuts(cardId: string, paidOnText: string): Promise<CardPaymentShortcuts> {
    try {
      const card = await this.requireCard(cardId);
      const [purchases, payments] = await this.cardState(card.id);
      const paidOn = parseCardDate(paidOnText);
      validatePaymentDate(paidOn, payments, parseDay(todayISO(this.ctx.now())));
      const { minimumPayment, totalPayment } = cardStatement(card, purchases, payments, paidOn, CURRENCY);
      return { ok: true, thisMonth: minimumPayment.amount.toString(), max: totalPayment.amount.toString() };
    } catch (e) {
      return { ok: false, error: toMessage(e), ...(isExpected(e) ? {} : { retry: true }) };
    }
  }

  /** Quita el último pago único de la tarjeta y sus movimientos, en una sola escritura. */
  undoLastCardPayment(cardId: string, input: { paymentId?: string } = {}): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const card = await this.requireCard(cardId);
      const payments = await this.ctx.cardPayments.findByCard(card.id);
      const last = payments[payments.length - 1];
      if (input.paymentId !== undefined && input.paymentId !== last?.id) return; // Segundo toque.
      if (!last) throw new AppError(NOTHING_TO_UNDO);
      const changes = this.afterSeqChanges(last, await this.ctx.purchases.findByCard(card.id));
      if (!(await this.ctx.ledger.removeCardPaymentEvent(last, changes))) throw new AppError(CARD_CHANGED);
    });
  }

  /**
   * Las compras cuadradas que ya contaban el pago que se deshace. Si les tocó las cuotas, no se puede: cambiaría la plata
   * de una cuenta sin cambiar la deuda. Si no, su último pago al cuadrar baja con él, para que el próximo pago cuente.
   */
  private afterSeqChanges(last: CardPayment, purchases: readonly CardPurchase[]) {
    const changes: { before: CardPurchase; after: CardPurchase }[] = [];
    for (const p of purchases) {
      const adjustment = p.adjustment;
      if (!adjustment || adjustment.afterSeq < last.seq) continue;
      if (touchesInstallments(last, p.id)) {
        throw new AppError(`Este pago es anterior a cuadrar «${p.description}» con el extracto. Para deshacerlo, primero quita el ajuste de esa compra.`);
      }
      changes.push({ before: p, after: p.adjust({ ...adjustment, afterSeq: last.seq - 1 }) });
    }
    return changes;
  }

  /** Fecha límite del extracto que se cuadraría hoy: la próxima fecha de pago, con el mismo «hoy» que usa `adjustPurchase`. */
  statementDueDate(dueDay: number): string {
    return isoDay(nextPaymentDate(this.today(), dueDay));
  }

  /** Antes y después de cuadrar una compra con el extracto, al día de hoy. No escribe nada. */
  async previewAdjustment(purchaseId: string, input: AdjustmentInput): Promise<AdjustmentPreviewResult> {
    try {
      const purchase = await this.requirePurchase(purchaseId);
      const card = await this.requireCard(purchase.cardId);
      const [purchases, payments] = await this.cardState(card.id);
      const today = this.today();
      const adjusted = this.adjustedPurchase(purchase, card, payments, input, today);
      const after = purchases.map((p) => (p.id === purchase.id ? adjusted : p));
      return {
        ok: true,
        preview: {
          dueDate: isoDay(adjusted.adjustment!.dueDate),
          before: figuresOf(card, purchases, payments, purchase.id, today),
          after: figuresOf(card, after, payments, purchase.id, today),
        },
      };
    } catch (e) {
      return { ok: false, error: toMessage(e) };
    }
  }

  /** Cuadra la compra con el extracto (o reemplaza el ajuste). No crea movimientos ni cambia saldos. */
  adjustPurchase(purchaseId: string, input: AdjustmentInput): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const purchase = await this.requirePurchase(purchaseId);
      const card = await this.requireCard(purchase.cardId);
      const payments = await this.ctx.cardPayments.findByCard(card.id);
      const adjusted = this.adjustedPurchase(purchase, card, payments, input, this.today());
      if (!(await this.ctx.ledger.writeAdjustment(purchase, adjusted, lastSeqOf(payments)))) throw new AppError(ADJUST_CHANGED);
    });
  }

  /** Quita el ajuste: la compra vuelve exactamente a como estaba. No se puede si un pago posterior tocó sus cuotas. */
  removeAdjustment(purchaseId: string): Promise<ActionResult> {
    return writeAction(this.ctx, async () => {
      const purchase = await this.requirePurchase(purchaseId);
      const adjustment = purchase.adjustment;
      if (!adjustment) return; // Segundo toque.
      const payments = await this.ctx.cardPayments.findByCard(purchase.cardId);
      const locked = adjustmentLock(purchase, payments, todayISO(this.ctx.now()), 'quitar el ajuste');
      if (locked) throw new AppError(locked);
      if (!(await this.ctx.ledger.writeAdjustment(purchase, purchase.withoutAdjustment(), lastSeqOf(payments)))) throw new AppError(ADJUST_CHANGED);
    });
  }

  /** La compra cuadrada con lo que se copió del extracto: fecha límite la próxima de pago y el último pago de la tarjeta. */
  private adjustedPurchase(purchase: CardPurchase, card: CreditCard, payments: readonly CardPayment[], input: AdjustmentInput, today: Date): CardPurchase {
    const locked = adjustmentLock(purchase, payments, isoDay(today), 'volver a cuadrarla');
    if (locked) throw new AppError(locked);
    const adjustment: StatementAdjustment = {
      madeOn: today,
      afterSeq: lastSeqOf(payments),
      dueDate: nextPaymentDate(today, card.dueDay),
      capital: parseMoney(input.capital, 'El capital'),
      interest: parseMoney(input.interest, 'Los intereses'),
      balance: parseMoney(input.balance, 'El saldo'),
      remaining: input.remaining,
      nextDueDate: parseCardDate(input.nextDueDate),
      dueDayAnchor: card.dueDay,
    };
    const adjusted = purchase.adjust(adjustment);
    assertAdjustmentFits(adjusted);
    return adjusted;
  }

  /** Hoy, día calendario de Colombia. */
  private today(): Date {
    return parseDay(todayISO(this.ctx.now()));
  }

  private cardState(cardId: string): Promise<[CardPurchase[], CardPayment[]]> {
    return Promise.all([this.ctx.purchases.findByCard(cardId), this.ctx.cardPayments.findByCard(cardId)]);
  }

  /** Valida monto y fecha (día calendario de Colombia) y reparte el pago al día en que se hizo. */
  private planPayment(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], input: CardPaymentPreviewInput) {
    const amount = parseMoney(input.amount);
    const paidOn = parseCardDate(input.paidOn);
    validatePaymentDate(paidOn, payments, parseDay(todayISO(this.ctx.now())));
    const snapshot = cardSnapshot(card, purchases, payments, paidOn);
    const preview = paymentPreview(card, purchases, payments, paidOn, amount, snapshot);
    return { amount, paidOn, preview, snapshot };
  }

  /**
   * Movimientos de un pago único: por cada compra, todo su capital (lo debido, lo del pago siguiente y lo que baja sus
   * cuotas, con su categoría), el interés y la comisión;
   * luego cada cuota de manejo. Juntos suman exactamente el pago. Los de valor cero no se crean. Ids `pt-<pago>-<nn>` en ese orden.
   */
  private cardPaymentMovements(card: CreditCard, purchases: readonly CardPurchase[], preview: PaymentPreview, paymentId: string, accountId: string, date: Date): Transaction[] {
    const byId = new Map(purchases.map((p) => [p.id, p]));
    const parts: { amount: Money; description: string; category?: string }[] = [];
    for (const p of preview.purchases) {
      const purchase = byId.get(p.purchaseId)!;
      // Todo el capital de la compra en un movimiento: lo que se debía, lo del pago siguiente y lo que baja sus cuotas.
      parts.push({ amount: p.capital.add(p.advanceCapital).add(p.extra), description: fitDescription(purchase.description, ' (pago de tarjeta)'), category: purchase.category });
      parts.push({ amount: p.interest, description: fitDescription(`Intereses ${purchase.description}`, ''), category: INTEREST_CATEGORY });
      parts.push({ amount: p.commission, description: fitDescription(purchase.description, ' (comisión)'), category: INTEREST_CATEGORY });
    }
    for (const fee of preview.fees) {
      parts.push({ amount: fee.amount, description: fitDescription(`Manejo ${card.name}`, ` (${formatMonthLong(fee.month)})`), category: INTEREST_CATEGORY });
    }
    return parts
      .filter((part) => part.amount.isPositive())
      .map((part, i) =>
        TransactionFactory.create({
          id: `pt-${paymentId}-${String(i + 1).padStart(2, '0')}`,
          type: 'EXPENSE',
          accountId,
          amount: part.amount,
          date,
          description: part.description,
          category: part.category,
        }),
      );
  }

  /** Los pagos y deshacer del sistema anterior solo valen mientras la tarjeta no tenga pagos únicos. */
  private async assertLegacyAllowed(cardId: string): Promise<void> {
    if ((await this.ctx.cardPayments.countByCard(cardId)) > 0) throw new AppError(LEGACY_LOCKED);
  }

  /** Escritura del sistema anterior: si al guardar resulta que la tarjeta ya tiene pagos únicos, se avisa. */
  private async legacyWrite(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (e) {
      if (e instanceof LegacyLockedError) throw new AppError(LEGACY_LOCKED);
      throw e;
    }
  }

  private buildCard(id: string, input: CardInput, feeStartMonth: string, feesSettledThrough?: string): CreditCard {
    assertTextLength('name', input.name);
    return CreditCard.create({
      id,
      name: input.name,
      dueDay: input.dueDay,
      cutDay: input.cutDay,
      paymentAccountId: input.paymentAccountId,
      fee: feeOf(input),
      rate: rateOf(input),
      feeStartMonth,
      feesSettledThrough,
    });
  }

  private payments(
    purchase: CardPurchase,
    accountId: string,
    date: Date,
    p: { capitalId: string; capital: Money; capitalDescription: string; interestId: string; interest: Money; interestDescription: string },
  ): Transaction[] {
    const out: Transaction[] = [];
    if (p.capital.isPositive()) {
      out.push(TransactionFactory.create({ id: p.capitalId, type: 'EXPENSE', accountId, amount: p.capital, date, description: p.capitalDescription, category: purchase.category }));
    }
    if (p.interest.isPositive()) {
      out.push(TransactionFactory.create({ id: p.interestId, type: 'EXPENSE', accountId, amount: p.interest, date, description: p.interestDescription, category: INTEREST_CATEGORY }));
    }
    return out;
  }

  private parseInterest(raw: string): Money {
    const interest = parseMoney(raw);
    if (interest.isNegative()) throw new AppError('El interés no puede ser negativo.');
    return interest;
  }

  private assertLockedFieldsUnchanged(existing: CardPurchase, input: PurchaseInput): void {
    const sameAmount = parseMoney(input.amount).amount === existing.amount.amount;
    const sameDates = parseCardDate(input.purchaseDate).getTime() === existing.purchaseDate.getTime() && parseCardDate(input.firstDueDate).getTime() === existing.firstDueDate.getTime();
    const unchanged =
      input.cardId === existing.cardId &&
      sameAmount &&
      (input.commission === undefined || parseCommission(input.commission).amount === existing.commission.amount) &&
      input.installments === existing.installments &&
      sameDates &&
      (input.paidInstallments === undefined || input.paidInstallments === existing.paidInstallments) &&
      (input.withoutInterest === undefined || input.withoutInterest === (existing.monthlyRatePpm === 0));
    if (!unchanged) throw new AppError(LOCKED_PURCHASE);
  }

  /** El sistema anterior de pago no sabe repartir la comisión: si la compra aún la debe, se paga con el pago único de la tarjeta. */
  private async assertNoCommissionOwed(purchase: CardPurchase): Promise<void> {
    if (commissionOwed(purchase, await this.ctx.cardPayments.findByCard(purchase.cardId)).isPositive()) {
      throw new AppError('Esta compra tiene comisión pendiente: págala con «Pagar tarjeta».');
    }
  }

  private termsOf(card: CreditCard): CardTerms {
    return { id: card.id, dueDay: card.dueDay, cutDay: card.cutDay ?? null, ...cutHistoryView(card), monthlyRatePpm: card.rate?.monthlyPpm ?? 0 };
  }

  private async requireCard(id: string): Promise<CreditCard> {
    const card = await this.ctx.cards.findById(id);
    if (!card) throw notFound('esa tarjeta');
    return card;
  }

  private async requirePurchase(id: string): Promise<CardPurchase> {
    const purchase = await this.ctx.purchases.findById(id);
    if (!purchase) throw notFound('esa compra');
    return purchase;
  }

  private async assertAccount(accountId: string): Promise<void> {
    if (!(await this.ctx.accounts.findById(accountId))) throw new UnknownAccountError(accountId);
  }
}
