import {
  ACCOUNT_TYPES,
  Account,
  CardPurchase,
  CreditCard,
  DomainValidationError,
  FREQUENCIES,
  InterestRate,
  InvalidMoneyError,
  MAX_MV_PPM,
  Money,
  ScheduledExpense,
  ScheduledIncome,
  TRANSACTION_TYPES,
  TransactionFactory,
  cardCommitmentsWithPayments,
  cardDebtWithPayments,
  createCardPayment,
  validatePaymentDate,
  type AccountType,
  type Allocation,
  type CardFee,
  type CardPayment,
  type CutChange,
  type ExtraMode,
  type Frequency,
  type StatementAdjustment,
  type Transaction,
  type TransactionType,
} from '@finanzas/domain';
import type { LedgerSnapshot, LedgerWrite } from '@/data/idb-ledger-store';
import { MAX_CARD_ID, MAX_CARD_PAYMENTS, MAX_CARD_PURCHASES, MAX_CREDIT_CARDS, MAX_IMPORT_TEXT, adjustmentFits, isInt64 } from './limits';
import { isoDay, parseDay } from './support';
import { toAccountView, toScheduledView, toTransactionView } from './views';

/** Versión del formato del archivo. Subirla cuando cambie la forma de los datos. */
export const BACKUP_VERSION = 8;

/** Tamaño máximo del archivo de copia (bytes). */
export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
/** Cantidad máxima de elementos por lista. */
export const MAX_ITEMS = { accounts: 500, transactions: 200_000, scheduledExpenses: 2_000, scheduledIncomes: 2_000, creditCards: MAX_CREDIT_CARDS, cardPurchases: MAX_CARD_PURCHASES, cardPayments: MAX_CARD_PAYMENTS } as const;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
export const UNUSABLE_PREFIX = 'La copia no se puede usar: ';
const LABEL_MAX = 40;
const REMINDER_DAYS = 7;
const DAY_MS = 86_400_000;

export interface BackupFile {
  version: number;
  exportedAt: string;
  accounts: ReturnType<typeof toAccountView>[];
  transactions: ReturnType<typeof toTransactionView>[];
  scheduledExpenses: ReturnType<typeof toScheduledView>[];
  scheduledIncomes: ReturnType<typeof toScheduledView>[];
  creditCards: ReturnType<typeof toCardRow>[];
  cardPurchases: ReturnType<typeof toPurchaseRow>[];
  cardPayments: ReturnType<typeof toCardPaymentRow>[];
}

export interface BackupSummary {
  accounts: number;
  transactions: number;
  scheduledExpenses: number;
  scheduledIncomes: number;
  creditCards: number;
  cardPurchases: number;
  cardPayments: number;
  exportedAt: string;
}

export type ParsedBackup =
  | { ok: true; snapshot: LedgerSnapshot; summary: BackupSummary }
  | { ok: false; error: string };

export function backupFileName(now: Date): string {
  return `mis-finanzas-${now.toISOString().slice(0, 10)}.json`;
}

function toCardRow(c: CreditCard) {
  return {
    id: c.id,
    name: c.name,
    dueDay: c.dueDay,
    cutDay: c.cutDay ?? null,
    ...(c.cutHistory.length > 0 ? { cutHistory: c.cutHistory.map((h) => ({ until: isoDay(h.until), cutDay: h.cutDay })) } : {}),
    paymentAccountId: c.paymentAccountId,
    fee: c.fee.kind === 'NONE' ? { kind: c.fee.kind } : { kind: c.fee.kind, amount: c.fee.amount.toJSON() },
    rate: c.rate ? { basis: c.rate.basis, ppm: c.rate.ppm } : null,
    feeStartMonth: c.feeStartMonth,
    feesSettledThrough: c.feesSettledThrough ?? null,
  };
}

function toAdjustmentRow(a: StatementAdjustment) {
  return {
    madeOn: isoDay(a.madeOn),
    afterSeq: a.afterSeq,
    dueDate: isoDay(a.dueDate),
    capital: a.capital.toJSON(),
    interest: a.interest.toJSON(),
    balance: a.balance.toJSON(),
    remaining: a.remaining,
    nextDueDate: isoDay(a.nextDueDate),
    ...(a.dueDayAnchor === undefined ? {} : { dueDayAnchor: a.dueDayAnchor }),
  };
}

function toPurchaseRow(p: CardPurchase) {
  return {
    id: p.id,
    cardId: p.cardId,
    description: p.description,
    category: p.category ?? null,
    amount: p.amount.toJSON(),
    installments: p.installments,
    purchaseDate: isoDay(p.purchaseDate),
    firstDueDate: isoDay(p.firstDueDate),
    monthlyRatePpm: p.monthlyRatePpm,
    paidInstallments: p.paidInstallments,
    closedOn: p.closedOn ? isoDay(p.closedOn) : null,
    dueDayAnchor: p.dueDayAnchor ?? null,
    commission: p.commission.isZero() ? null : p.commission.toJSON(),
    // Solo las compras cuadradas con el extracto traen el campo.
    ...(p.adjustment ? { adjustment: toAdjustmentRow(p.adjustment) } : {}),
  };
}

function toAllocationRow(a: Allocation) {
  if (a.kind === 'INSTALLMENT') return { kind: a.kind, purchaseId: a.purchaseId, number: a.number, interest: a.interest.toJSON(), capital: a.capital.toJSON() };
  if (a.kind === 'EXTRA') return { kind: a.kind, purchaseId: a.purchaseId, capital: a.capital.toJSON() };
  if (a.kind === 'COMMISSION') return { kind: a.kind, purchaseId: a.purchaseId, amount: a.amount.toJSON() };
  return { kind: a.kind, month: a.month, amount: a.amount.toJSON() };
}

function toCardPaymentRow(p: CardPayment) {
  return {
    id: p.id,
    cardId: p.cardId,
    seq: p.seq,
    paidOn: isoDay(p.paidOn),
    fromAccountId: p.fromAccountId,
    total: p.total.toJSON(),
    extraMode: p.extraMode ?? null,
    allocations: p.allocations.map(toAllocationRow),
    transactionIds: [...p.transactionIds],
  };
}

/**
 * La versión que se escribe: v8 solo si alguna tarjeta trae historial del corte. Sin él el formato es igual al de v7,
 * y escribirla como v7 deja que la versión publicada antes (que lee hasta v7) la restaure.
 */
function versionFor(snapshot: LedgerWrite): number {
  const anyHistory = (snapshot.creditCards ?? []).some((c) => (c.cutHistory ?? []).length > 0);
  return anyHistory ? BACKUP_VERSION : CUT_HISTORY_SINCE - 1;
}

export function serializeBackup(snapshot: LedgerWrite, exportedAt: Date): string {
  const file: BackupFile = {
    version: versionFor(snapshot),
    exportedAt: exportedAt.toISOString(),
    accounts: snapshot.accounts.map(toAccountView),
    transactions: snapshot.transactions.map(toTransactionView),
    scheduledExpenses: snapshot.scheduledExpenses.map(toScheduledView),
    scheduledIncomes: snapshot.scheduledIncomes.map(toScheduledView),
    creditCards: (snapshot.creditCards ?? []).map(toCardRow),
    cardPurchases: (snapshot.cardPurchases ?? []).map(toPurchaseRow),
    cardPayments: (snapshot.cardPayments ?? []).map(toCardPaymentRow),
  };
  return JSON.stringify(file);
}

const NOT_A_BACKUP = 'Este archivo no parece una copia de seguridad de Mis Finanzas.';
const TOO_BIG = 'El archivo pesa más de 50 MB, el máximo que la app puede recuperar.';
const TOO_MANY = 'La copia tiene más datos de los que la app puede manejar, así que no se puede usar.';
const DAMAGED = 'La copia de seguridad está dañada o incompleta, así que no se puede usar.';
const NEWER = 'Esta copia fue hecha con una versión más nueva de la app. Actualiza la app e inténtalo de nuevo.';

/** Revisa el tamaño del archivo ANTES de leerlo. Devuelve el mensaje de error o null si está bien. */
export function checkBackupFileSize(size: number): string | null {
  return size > MAX_BACKUP_BYTES ? TOO_BIG : null;
}

class Invalid extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => {
  if (typeof v !== 'string') throw new Invalid(DAMAGED);
  return v;
};
type Kind = 'account' | 'transaction' | 'scheduled' | 'income' | 'card' | 'purchase' | 'cardPayment';
/** Cómo nombrar el dato en los mensajes: «la cuenta «X»» o, si no hay texto que lo identifique, «una cuenta». */
function labelOf(kind: Kind, identifier: unknown): string {
  const nouns = {
    account: ['la cuenta', 'una cuenta'],
    transaction: ['el movimiento', 'un movimiento'],
    scheduled: ['el gasto programado', 'un gasto programado'],
    income: ['el ingreso programado', 'un ingreso programado'],
    card: ['la tarjeta', 'una tarjeta'],
    purchase: ['la compra', 'una compra'],
    cardPayment: ['un pago de la tarjeta', 'un pago de una tarjeta'],
  } as const;
  const [named, generic] = nouns[kind];
  if (typeof identifier !== 'string' || identifier.trim().length === 0) return generic;
  const shown = identifier.length > LABEL_MAX ? `${identifier.slice(0, LABEL_MAX)}…` : identifier;
  return `${named} «${shown}»`;
}
const text = (v: unknown, who: string): string => {
  const s = str(v);
  if (s.length > MAX_IMPORT_TEXT) {
    throw new Invalid(`${UNUSABLE_PREFIX}${who} tiene un texto demasiado largo (máximo 2.000 caracteres).`);
  }
  return s;
};
const id = (v: unknown): string => {
  const s = str(v);
  if (!ID_PATTERN.test(s)) throw new Invalid(DAMAGED);
  return s;
};
const optStr = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : str(v));
const optText = (v: unknown, who: string): string | undefined => (v === null || v === undefined ? undefined : text(v, who));
const money = (v: unknown, who: string): Money => {
  if (!isObj(v)) throw new Invalid(DAMAGED);
  const amount = str(v.amount);
  const currency = str(v.currency);
  if (!/^-?\d+$/.test(amount)) throw new Invalid(DAMAGED);
  const value = BigInt(amount);
  if (!isInt64(value)) throw new Invalid(`${UNUSABLE_PREFIX}${who} tiene un monto demasiado grande.`);
  return Money.of(value, currency);
};
const date = (v: unknown): Date => {
  const d = new Date(str(v));
  if (Number.isNaN(d.getTime())) throw new Invalid(DAMAGED);
  return d;
};
const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T => {
  if (!allowed.includes(v as T)) throw new Invalid(DAMAGED);
  return v as T;
};
const arrayOf = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw new Invalid(NOT_A_BACKUP);
  return v;
};

function parseAccount(raw: unknown): Account {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const who = labelOf('account', raw.name);
  // El monto se revisa antes que el texto: así el mensaje puede nombrar el dato aunque su texto esté dañado.
  const initialBalance = money(raw.initialBalance, who);
  return Account.create({
    id: id(raw.id),
    name: text(raw.name, who),
    type: oneOf<AccountType>(ACCOUNT_TYPES, raw.type),
    initialBalance,
  });
}

function parseTransaction(raw: unknown): Transaction {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const who = labelOf('transaction', raw.description);
  const common = {
    id: id(raw.id),
    amount: money(raw.amount, who),
    date: date(raw.date),
    description: text(raw.description, who),
    category: optText(raw.category, who),
  };
  const type = oneOf<TransactionType>(TRANSACTION_TYPES, raw.type);
  if (type === 'TRANSFER') {
    return TransactionFactory.create({ ...common, type, fromAccountId: id(raw.fromAccountId), toAccountId: id(raw.toAccountId) });
  }
  return TransactionFactory.create({ ...common, type, accountId: id(raw.accountId) });
}

/** Campos que comparten los gastos y los ingresos programados en el archivo. */
function parseSchedule(raw: unknown, kind: 'scheduled' | 'income') {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const endDate = optStr(raw.endDate);
  const settledThrough = optStr(raw.settledThrough);
  const who = labelOf(kind, raw.description);
  const amount = money(raw.amount, who);
  return {
    id: id(raw.id),
    description: text(raw.description, who),
    amount,
    accountId: id(raw.accountId),
    frequency: oneOf<Frequency>(FREQUENCIES, raw.frequency),
    startDate: date(raw.startDate),
    endDate: endDate ? date(endDate) : undefined,
    settledThrough: settledThrough ? date(settledThrough) : undefined,
    category: optText(raw.category, who),
  };
}

const parseScheduled = (raw: unknown): ScheduledExpense => ScheduledExpense.create(parseSchedule(raw, 'scheduled'));
const parseIncome = (raw: unknown): ScheduledIncome => ScheduledIncome.create(parseSchedule(raw, 'income'));

const unusable = (who: string, problem: string) => new Invalid(`${UNUSABLE_PREFIX}${who} ${problem}`);
const invalidData = (who: string) => unusable(who, 'tiene datos que no son válidos.');
const invalidRate = (who: string) => unusable(who, 'tiene una tasa de interés que no es válida.');

/** Los errores del dominio de una tarjeta o compra se dicen nombrando el dato. */
function checked<T>(who: string, build: () => T): T {
  try {
    return build();
  } catch (e) {
    if (e instanceof Invalid) throw e;
    throw invalidData(who);
  }
}

function cardScopedId(v: unknown, who: string): string {
  const value = id(v);
  // `cp-<compra>-liq` y `cf-<tarjeta>-AAAA-MM` deben caber en un id válido de movimiento.
  if (value.length > MAX_CARD_ID) throw unusable(who, 'tiene un identificador demasiado largo.');
  return value;
}

function cardDate(v: unknown, who: string): Date {
  try {
    const d = parseDay(str(v));
    if (d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) throw new Invalid('');
    return d;
  } catch {
    throw unusable(who, 'tiene una fecha que no es válida.');
  }
}

function parseCardFee(raw: unknown, who: string): CardFee {
  if (!isObj(raw)) throw invalidData(who);
  const kind = checked(who, () => oneOf(['NONE', 'FIXED_MONTHLY', 'ON_MOVEMENT'] as const, raw.kind));
  return kind === 'NONE' ? { kind } : { kind, amount: money(raw.amount, who) };
}

function parseCardRate(raw: unknown, who: string): InterestRate | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (!isObj(raw)) throw invalidRate(who);
  try {
    return InterestRate.create({ basis: raw.basis as 'MV' | 'EA', ppm: raw.ppm as number });
  } catch {
    throw invalidRate(who);
  }
}

/** Desde esta versión una tarjeta puede traer el historial de su día de corte. */
const CUT_HISTORY_SINCE = 8;

/** Historial del corte: ausente o null es que nunca cambió; el orden y los días los valida la tarjeta. */
function parseCutHistory(raw: unknown, who: string, version: number): CutChange[] | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (version < CUT_HISTORY_SINCE || !Array.isArray(raw)) throw invalidData(who);
  return raw.map((item) => {
    if (!isObj(item) || typeof item.cutDay !== 'number') throw invalidData(who);
    return { until: cardDate(item.until, who), cutDay: item.cutDay };
  });
}

function parseCard(raw: unknown, version: number): CreditCard {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const who = labelOf('card', raw.name);
  const cardId = cardScopedId(raw.id, who);
  // Monto y tasa antes que el texto: así el mensaje puede nombrar el dato aunque su texto esté dañado.
  const fee = parseCardFee(raw.fee, who);
  const rate = parseCardRate(raw.rate, who);
  const name = text(raw.name, who);
  const cutHistory = parseCutHistory(raw.cutHistory, who, version);
  return checked(who, () =>
    CreditCard.create({
      id: cardId,
      name,
      dueDay: raw.dueDay as number,
      cutDay: raw.cutDay === null || raw.cutDay === undefined ? undefined : (raw.cutDay as number),
      cutHistory,
      paymentAccountId: id(raw.paymentAccountId),
      fee,
      rate,
      feeStartMonth: str(raw.feeStartMonth),
      feesSettledThrough: optStr(raw.feesSettledThrough),
    }),
  );
}

/** Desde esta versión el archivo trae comisiones; en una copia anterior, una comisión es un dato que no puede estar. */
const COMMISSION_SINCE = 6;

/** Comisión de una compra; ausente o null vale 0 en cualquier versión. */
function parseCommission(raw: unknown, who: string, version: number): Money | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (version < COMMISSION_SINCE) throw invalidData(who);
  return money(raw, who);
}

/** Desde esta versión una compra puede traer su ajuste con el extracto. */
const ADJUSTMENT_SINCE = 7;

/** Ajuste con el extracto de una compra; ausente o null es una compra sin ajuste. Lo demás lo valida la compra. */
function parseAdjustment(raw: unknown, who: string, version: number): StatementAdjustment | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (version < ADJUSTMENT_SINCE || !isObj(raw)) throw invalidData(who);
  const { afterSeq, remaining, dueDayAnchor } = raw;
  if (typeof afterSeq !== 'number' || typeof remaining !== 'number') throw invalidData(who);
  if (dueDayAnchor !== undefined && typeof dueDayAnchor !== 'number') throw invalidData(who);
  return {
    madeOn: cardDate(raw.madeOn, who),
    afterSeq,
    dueDate: cardDate(raw.dueDate, who),
    capital: money(raw.capital, who),
    interest: money(raw.interest, who),
    balance: money(raw.balance, who),
    remaining,
    nextDueDate: cardDate(raw.nextDueDate, who),
    ...(dueDayAnchor === undefined ? {} : { dueDayAnchor }),
  };
}

function parsePurchase(raw: unknown, version: number): CardPurchase {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const who = labelOf('purchase', raw.description);
  const purchaseId = cardScopedId(raw.id, who);
  const amount = money(raw.amount, who);
  const commission = parseCommission(raw.commission, who, version);
  const ppm = raw.monthlyRatePpm;
  if (typeof ppm !== 'number' || !Number.isSafeInteger(ppm) || ppm < 0 || ppm > MAX_MV_PPM) throw invalidRate(who);
  const description = text(raw.description, who);
  const category = optText(raw.category, who);
  const installments = raw.installments as number;
  const paidInstallments = raw.paidInstallments as number;
  if (Number.isInteger(installments) && Number.isInteger(paidInstallments) && paidInstallments > installments) {
    throw unusable(who, 'tiene más cuotas pagadas que cuotas.');
  }
  const purchaseDate = cardDate(raw.purchaseDate, who);
  const firstDueDate = cardDate(raw.firstDueDate, who);
  const closedOn = raw.closedOn === null || raw.closedOn === undefined ? undefined : cardDate(raw.closedOn, who);
  const adjustment = parseAdjustment(raw.adjustment, who, version);
  const purchase = checked(who, () =>
    CardPurchase.create({
      id: purchaseId,
      cardId: id(raw.cardId),
      description,
      category,
      amount,
      installments,
      purchaseDate,
      firstDueDate,
      monthlyRatePpm: ppm,
      paidInstallments,
      commission,
      closedOn,
      dueDayAnchor: raw.dueDayAnchor === null || raw.dueDayAnchor === undefined ? undefined : (raw.dueDayAnchor as number),
      adjustment,
    }),
  );
  // Igual que al cuadrar en la app: cada monto cabe, pero la suma de lo que puede cobrar también tiene que caber.
  if (!adjustmentFits(purchase)) throw invalidData(who);
  return purchase;
}

function scopedId(v: unknown, who: string, max = MAX_CARD_ID): string {
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) throw unusable(who, 'tiene un identificador que no es válido.');
  if (v.length > max) throw unusable(who, 'tiene un identificador demasiado largo.');
  return v;
}

const ALLOCATION_KINDS = ['INSTALLMENT', 'EXTRA', 'COMMISSION', 'FEE'] as const;

function parseAllocation(raw: unknown, who: string, version: number): Allocation {
  if (!isObj(raw)) throw invalidData(who);
  const kind = raw.kind as (typeof ALLOCATION_KINDS)[number];
  if (!ALLOCATION_KINDS.includes(kind) || (kind === 'COMMISSION' && version < COMMISSION_SINCE)) throw invalidData(who);
  if (kind === 'FEE') {
    if (typeof raw.month !== 'string') throw invalidData(who);
    return { kind, month: raw.month, amount: money(raw.amount, who) };
  }
  const purchaseId = scopedId(raw.purchaseId, who);
  if (kind === 'EXTRA') return { kind, purchaseId, capital: money(raw.capital, who) };
  if (kind === 'COMMISSION') return { kind, purchaseId, amount: money(raw.amount, who) };
  return { kind, purchaseId, number: raw.number as number, interest: money(raw.interest, who), capital: money(raw.capital, who) };
}

/** Un pago de tarjeta: se nombra por su tarjeta («un pago de la tarjeta «Visa»»). */
function parseCardPayment(raw: unknown, cardNames: ReadonlyMap<string, string>, version: number): CardPayment {
  if (!isObj(raw)) throw new Invalid(DAMAGED);
  const cardName = typeof raw.cardId === 'string' ? cardNames.get(raw.cardId) : undefined;
  if (cardName === undefined) throw new Invalid(`${UNUSABLE_PREFIX}un pago es de una tarjeta que no existe en la copia.`);
  const who = labelOf('cardPayment', cardName);
  const paymentId = scopedId(raw.id, who);
  const total = money(raw.total, who);
  if (!Array.isArray(raw.allocations) || !Array.isArray(raw.transactionIds)) throw invalidData(who);
  const allocations = raw.allocations.map((a) => parseAllocation(a, who, version));
  const transactionIds = raw.transactionIds.map((t) => scopedId(t, who, 100));
  const paidOn = cardDate(raw.paidOn, who);
  const extraMode = raw.extraMode === null || raw.extraMode === undefined ? undefined : (raw.extraMode as ExtraMode);
  const parts = allocations.reduce((sum, a) => sum + (a.kind === 'INSTALLMENT' ? a.interest.amount + a.capital.amount : a.kind === 'EXTRA' ? a.capital.amount : a.amount.amount), 0n);
  if (parts !== total.amount) throw unusable(who, 'tiene un reparto que no suma el total.');
  return checked(who, () =>
    createCardPayment({
      id: paymentId,
      cardId: raw.cardId as string,
      seq: raw.seq as number,
      paidOn,
      fromAccountId: id(raw.fromAccountId),
      total,
      extraMode,
      allocations,
      transactionIds,
    }),
  );
}

/**
 * Coherencia de los pagos de tarjeta con el resto de la copia: cuenta, compras y movimientos existentes,
 * orden único y fechas que no retroceden por tarjeta, y que la deuda se pueda calcular con ellos.
 * Una compra que ya no está (se borró después del pago) se acepta: el cálculo ignora lo que iba a ella.
 */
function assertCardPayments(
  payments: readonly CardPayment[],
  cards: readonly CreditCard[],
  purchases: readonly CardPurchase[],
  accountIds: ReadonlySet<string>,
  transactionIds: ReadonlySet<string>,
): void {
  const purchasesById = new Map(purchases.map((p) => [p.id, p]));
  const claimed = new Set<string>();
  const cardsById = new Map(cards.map((c) => [c.id, c]));
  const byCard = new Map<string, { seqs: Set<number>; payments: CardPayment[] }>();
  for (const p of payments) {
    const card = cardsById.get(p.cardId)!;
    const who = labelOf('cardPayment', card.name);
    if (!accountIds.has(p.fromAccountId)) throw unusable(who, 'se pagó desde una cuenta que no existe en la copia.');
    for (const a of p.allocations) {
      const purchase = a.kind === 'FEE' ? undefined : purchasesById.get(a.purchaseId);
      if (!purchase) continue;
      if (purchase.cardId !== p.cardId) throw unusable(who, 'reparte plata a una compra de otra tarjeta.');
      // La app no liquida una compra con comisión pagada. El cálculo de abajo se salta las cerradas, por eso se mira aquí.
      if (a.kind === 'COMMISSION' && purchase.isClosed) throw invalidData(who);
    }
    for (const t of p.transactionIds) {
      if (!transactionIds.has(t)) throw unusable(who, 'tiene movimientos que no están en la copia.');
      if (claimed.has(t)) throw unusable(who, 'comparte un movimiento con otro pago.');
      claimed.add(t);
    }
    let own = byCard.get(p.cardId);
    if (!own) byCard.set(p.cardId, (own = { seqs: new Set(), payments: [] }));
    if (own.seqs.has(p.seq)) throw unusable(who, 'tiene el mismo orden que otro pago de esa tarjeta.');
    own.seqs.add(p.seq);
    own.payments.push(p);
  }
  const purchasesByCard = new Map<string, CardPurchase[]>();
  for (const p of purchases) {
    const list = purchasesByCard.get(p.cardId);
    if (list) list.push(p);
    else purchasesByCard.set(p.cardId, [p]);
  }
  for (const [cardId, own] of byCard) {
    const card = cardsById.get(cardId)!;
    const who = labelOf('cardPayment', card.name);
    const sorted = [...own.payments].sort((a, b) => a.seq - b.seq);
    const last = sorted[sorted.length - 1]!.paidOn;
    const cardPurchases = purchasesByCard.get(cardId) ?? [];
    checked(who, () => {
      // Cada fecha contra la del pago anterior: si no retroceden, el último es el más reciente.
      sorted.forEach((p, i) => validatePaymentDate(p.paidOn, i > 0 ? [sorted[i - 1]!] : [], last));
      // Si los pagos no cuadran con las compras (más capital, interés o comisión que los de la compra…), el cálculo falla.
      cardDebtWithPayments([card], cardPurchases, sorted);
      cardCommitmentsWithPayments([card], cardPurchases, sorted, last, last);
    });
  }
}

/** Una compra se cuadra con el último pago que tenía su tarjeta: ese pago tiene que estar en la copia (0 = ninguno). */
function assertAdjustedAfterKnownPayments(purchases: readonly CardPurchase[], payments: readonly CardPayment[]): void {
  const lastSeq = new Map<string, number>();
  for (const p of payments) lastSeq.set(p.cardId, Math.max(lastSeq.get(p.cardId) ?? 0, p.seq));
  for (const p of purchases) {
    if (p.adjustment && p.adjustment.afterSeq > (lastSeq.get(p.cardId) ?? 0)) {
      throw unusable(labelOf('purchase', p.description), 'se cuadró con un pago de la tarjeta que no está en la copia.');
    }
  }
}

function assertUniqueIds(items: readonly { id: string }[]): void {
  if (new Set(items.map((i) => i.id)).size !== items.length) {
    throw new Invalid('La copia tiene datos repetidos, así que no se puede usar.');
  }
}

/**
 * Valida una copia de seguridad SIN tocar nada: sólo si todo es coherente devuelve los datos
 * (ya como entidades del dominio) y un resumen para que la persona confirme.
 */
export function parseBackup(text: string): ParsedBackup {
  try {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Invalid(NOT_A_BACKUP);
    }
    if (!isObj(json) || typeof json.version !== 'number' || !Number.isInteger(json.version) || json.version < 1) {
      throw new Invalid(NOT_A_BACKUP);
    }
    if (json.version > BACKUP_VERSION) throw new Invalid(NEWER);
    const version = json.version;
    const accountsRaw = arrayOf(json.accounts);
    const transactionsRaw = arrayOf(json.transactions);
    const scheduledRaw = arrayOf(json.scheduledExpenses);
    // Las copias v1 no traen ingresos programados (valen vacío); desde la v2 la lista es obligatoria.
    if (json.version >= 2 && json.scheduledIncomes === undefined) throw new Invalid(DAMAGED);
    const incomesRaw = json.version >= 2 ? arrayOf(json.scheduledIncomes) : [];
    // Las copias v1 y v2 no traen tarjetas (valen vacío); desde la v3 las dos listas son obligatorias.
    if (json.version >= 3 && (json.creditCards === undefined || json.cardPurchases === undefined)) throw new Invalid(DAMAGED);
    const cardsRaw = json.version >= 3 ? arrayOf(json.creditCards) : [];
    const purchasesRaw = json.version >= 3 ? arrayOf(json.cardPurchases) : [];
    // Las copias v1 a v4 no traen pagos de tarjeta (valen vacío); desde la v5 la lista es obligatoria.
    if (json.version >= 5 && json.cardPayments === undefined) throw new Invalid(DAMAGED);
    const paymentsRaw = json.version >= 5 ? arrayOf(json.cardPayments) : [];
    if (
      accountsRaw.length > MAX_ITEMS.accounts ||
      transactionsRaw.length > MAX_ITEMS.transactions ||
      scheduledRaw.length > MAX_ITEMS.scheduledExpenses ||
      incomesRaw.length > MAX_ITEMS.scheduledIncomes ||
      cardsRaw.length > MAX_ITEMS.creditCards ||
      purchasesRaw.length > MAX_ITEMS.cardPurchases ||
      paymentsRaw.length > MAX_ITEMS.cardPayments
    ) {
      throw new Invalid(TOO_MANY);
    }
    if (typeof json.exportedAt !== 'string') throw new Invalid(NOT_A_BACKUP);

    let accounts: Account[];
    let transactions: Transaction[];
    let scheduledExpenses: ScheduledExpense[];
    let scheduledIncomes: ScheduledIncome[];
    let creditCards: CreditCard[];
    let cardPurchases: CardPurchase[];
    let cardPayments: CardPayment[];
    try {
      accounts = accountsRaw.map(parseAccount);
      transactions = transactionsRaw.map(parseTransaction);
      scheduledExpenses = scheduledRaw.map(parseScheduled);
      scheduledIncomes = incomesRaw.map(parseIncome);
      creditCards = cardsRaw.map((c) => parseCard(c, version));
      cardPurchases = purchasesRaw.map((p) => parsePurchase(p, version));
      const cardNames = new Map(creditCards.map((c) => [c.id, c.name]));
      cardPayments = paymentsRaw.map((p) => parseCardPayment(p, cardNames, version));
    } catch (e) {
      if (e instanceof Invalid) throw e;
      if (e instanceof DomainValidationError || e instanceof InvalidMoneyError || e instanceof RangeError || e instanceof SyntaxError) {
        throw new Invalid(DAMAGED);
      }
      throw e;
    }

    assertUniqueIds(accounts);
    assertUniqueIds(transactions);
    assertUniqueIds(scheduledExpenses);
    assertUniqueIds(scheduledIncomes);
    assertUniqueIds(creditCards);
    assertUniqueIds(cardPurchases);
    assertUniqueIds(cardPayments);
    const known = new Set(accounts.map((a) => a.id));
    const missingAccount = () => new Invalid('La copia tiene movimientos, gastos o ingresos de una cuenta que no existe en ella.');
    for (const t of transactions) if (t.accountIds().some((id) => !known.has(id))) throw missingAccount();
    for (const s of scheduledExpenses) if (!known.has(s.accountId)) throw missingAccount();
    for (const i of scheduledIncomes) if (!known.has(i.accountId)) throw missingAccount();
    const knownCards = new Set(creditCards.map((c) => c.id));
    for (const c of creditCards) {
      if (!known.has(c.paymentAccountId)) throw unusable(labelOf('card', c.name), 'se paga desde una cuenta que no existe en la copia.');
    }
    for (const p of cardPurchases) {
      if (!knownCards.has(p.cardId)) throw unusable(labelOf('purchase', p.description), 'es de una tarjeta que no existe en la copia.');
    }
    assertCardPayments(cardPayments, creditCards, cardPurchases, known, new Set(transactions.map((t) => t.id)));
    assertAdjustedAfterKnownPayments(cardPurchases, cardPayments);

    return {
      ok: true,
      snapshot: { accounts, transactions, scheduledExpenses, scheduledIncomes, creditCards, cardPurchases, cardPayments },
      summary: {
        accounts: accounts.length,
        transactions: transactions.length,
        scheduledExpenses: scheduledExpenses.length,
        scheduledIncomes: scheduledIncomes.length,
        creditCards: creditCards.length,
        cardPurchases: cardPurchases.length,
        cardPayments: cardPayments.length,
        exportedAt: json.exportedAt,
      },
    };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    return { ok: false, error: NOT_A_BACKUP };
  }
}

/** Recordatorio suave: hay datos y nunca se hizo copia, o la última tiene más de 7 días. */
export function isBackupReminderDue({ lastBackupAt, hasData, now }: { lastBackupAt: string | null; hasData: boolean; now: Date }): boolean {
  if (!hasData) return false;
  const last = lastBackupAt ? new Date(lastBackupAt).getTime() : Number.NaN;
  if (Number.isNaN(last)) return true;
  return now.getTime() - last > REMINDER_DAYS * DAY_MS;
}
