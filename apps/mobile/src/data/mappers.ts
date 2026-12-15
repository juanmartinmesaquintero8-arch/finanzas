import {
  ACCOUNT_TYPES,
  Account,
  CardPurchase,
  CreditCard,
  FREQUENCIES,
  InterestRate,
  Money,
  ScheduledExpense,
  ScheduledIncome,
  TransactionFactory,
  createCardPayment,
  type AccountType,
  type Allocation,
  type CardPayment,
  type CardFee,
  type Frequency,
  type StatementAdjustment,
  type Transaction,
} from '@finanzas/domain';
import { parseDay } from '@/application/support';
import type { StoredAccount, StoredAdjustment, StoredAllocation, StoredCardPayment, StoredCardPurchase, StoredCreditCard, StoredScheduledExpense, StoredScheduledIncome, StoredTransaction } from './database';

/** Separador de la clave compuesta `cuenta|fecha`. */
const KEY_SEP = '|';

export const accountDateKey = (accountId: string, isoDate: string): string => `${accountId}${KEY_SEP}${isoDate}`;
export const accountDateRange = (accountId: string): { lower: string; upper: string } => ({
  lower: `${accountId}${KEY_SEP}`,
  upper: `${accountId}${KEY_SEP}￿`,
});

export function toStoredAccount(a: Account): StoredAccount {
  return { id: a.id, name: a.name, type: a.type, initialBalance: a.initialBalance.amount.toString(), currency: a.currency };
}

export function toAccount(row: StoredAccount): Account {
  return Account.create({
    id: row.id,
    name: row.name,
    type: row.type as AccountType,
    initialBalance: Money.of(BigInt(row.initialBalance), row.currency),
  });
}

export function toStoredTransaction(t: Transaction): StoredTransaction {
  const x = t as Transaction & { accountId?: string; fromAccountId?: string; toAccountId?: string };
  const date = t.date.toISOString();
  const involved = t.type === 'TRANSFER' ? [x.fromAccountId, x.toAccountId] : [x.accountId];
  return {
    id: t.id,
    type: t.type,
    amount: t.amount.amount.toString(),
    currency: t.amount.currency,
    date,
    description: t.description,
    category: t.category ?? null,
    accountId: x.accountId ?? null,
    fromAccountId: x.fromAccountId ?? null,
    toAccountId: x.toAccountId ?? null,
    accountDates: involved.filter((id): id is string => !!id).map((id) => accountDateKey(id, date)),
  };
}

export function toTransaction(row: StoredTransaction): Transaction {
  const common = {
    id: row.id,
    amount: Money.of(BigInt(row.amount), row.currency),
    date: new Date(row.date),
    description: row.description,
    category: row.category ?? undefined,
  };
  if (row.type === 'TRANSFER') {
    return TransactionFactory.create({ ...common, type: 'TRANSFER', fromAccountId: row.fromAccountId!, toAccountId: row.toAccountId! });
  }
  return TransactionFactory.create({ ...common, type: row.type, accountId: row.accountId! });
}

export function toStoredScheduled(s: ScheduledExpense): StoredScheduledExpense {
  return {
    id: s.id,
    description: s.description,
    amount: s.amount.amount.toString(),
    currency: s.amount.currency,
    accountId: s.accountId,
    frequency: s.frequency,
    startDate: s.startDate.toISOString(),
    endDate: s.endDate?.toISOString() ?? null,
    settledThrough: s.settledThrough?.toISOString() ?? null,
    category: s.category ?? null,
  };
}

export function toScheduled(row: StoredScheduledExpense): ScheduledExpense {
  return ScheduledExpense.create({
    id: row.id,
    description: row.description,
    amount: Money.of(BigInt(row.amount), row.currency),
    accountId: row.accountId,
    frequency: row.frequency as Frequency,
    startDate: new Date(row.startDate),
    endDate: row.endDate ? new Date(row.endDate) : undefined,
    settledThrough: row.settledThrough ? new Date(row.settledThrough) : undefined,
    category: row.category ?? undefined,
  });
}

export function toStoredIncome(s: ScheduledIncome): StoredScheduledIncome {
  return {
    id: s.id,
    description: s.description,
    amount: s.amount.amount.toString(),
    currency: s.amount.currency,
    accountId: s.accountId,
    frequency: s.frequency,
    startDate: s.startDate.toISOString(),
    endDate: s.endDate?.toISOString() ?? null,
    settledThrough: s.settledThrough?.toISOString() ?? null,
    category: s.category ?? null,
  };
}

export function toIncome(row: StoredScheduledIncome): ScheduledIncome {
  return ScheduledIncome.create({
    id: row.id,
    description: row.description,
    amount: Money.of(BigInt(row.amount), row.currency),
    accountId: row.accountId,
    frequency: row.frequency as Frequency,
    startDate: new Date(row.startDate),
    endDate: row.endDate ? new Date(row.endDate) : undefined,
    settledThrough: row.settledThrough ? new Date(row.settledThrough) : undefined,
    category: row.category ?? undefined,
  });
}

export function toStoredCreditCard(c: CreditCard): StoredCreditCard {
  const feeAmount = c.fee.kind === 'NONE' ? null : c.fee.amount;
  const history = c.cutHistory.length > 0 ? { cutHistory: c.cutHistory.map((h) => ({ until: h.until.toISOString().slice(0, 10), cutDay: h.cutDay })) } : {};
  return {
    id: c.id,
    name: c.name,
    dueDay: c.dueDay,
    cutDay: c.cutDay ?? null,
    ...history,
    paymentAccountId: c.paymentAccountId,
    feeKind: c.fee.kind,
    feeAmount: feeAmount?.amount.toString() ?? null,
    currency: feeAmount?.currency ?? 'COP',
    rateBasis: c.rate?.basis ?? null,
    ratePpm: c.rate?.ppm ?? null,
    feeStartMonth: c.feeStartMonth,
    feesSettledThrough: c.feesSettledThrough ?? null,
  };
}

function toCardFee(row: StoredCreditCard): CardFee {
  if (row.feeKind === 'NONE') return { kind: 'NONE' };
  return { kind: row.feeKind, amount: Money.of(BigInt(row.feeAmount!), row.currency) };
}

export function toCreditCard(row: StoredCreditCard): CreditCard {
  return CreditCard.create({
    id: row.id,
    name: row.name,
    dueDay: row.dueDay,
    cutDay: row.cutDay ?? undefined,
    cutHistory: row.cutHistory?.map((h) => ({ until: parseDay(h.until), cutDay: h.cutDay })),
    paymentAccountId: row.paymentAccountId,
    fee: toCardFee(row),
    rate: row.rateBasis && row.ratePpm !== null ? InterestRate.create({ basis: row.rateBasis, ppm: row.ratePpm }) : undefined,
    feeStartMonth: row.feeStartMonth,
    feesSettledThrough: row.feesSettledThrough ?? undefined,
  });
}

export function toStoredAdjustment(a: StatementAdjustment): StoredAdjustment {
  return {
    madeOn: a.madeOn.toISOString(),
    afterSeq: a.afterSeq,
    dueDate: a.dueDate.toISOString(),
    capital: a.capital.amount.toString(),
    interest: a.interest.amount.toString(),
    balance: a.balance.amount.toString(),
    remaining: a.remaining,
    nextDueDate: a.nextDueDate.toISOString(),
    ...(a.dueDayAnchor === undefined ? {} : { dueDayAnchor: a.dueDayAnchor }),
  };
}

function toAdjustment(a: StoredAdjustment, currency: string): StatementAdjustment {
  const money = (v: string) => Money.of(BigInt(v), currency);
  return {
    madeOn: parseDay(a.madeOn),
    afterSeq: a.afterSeq,
    dueDate: parseDay(a.dueDate),
    capital: money(a.capital),
    interest: money(a.interest),
    balance: money(a.balance),
    remaining: a.remaining,
    nextDueDate: parseDay(a.nextDueDate),
    ...(a.dueDayAnchor === undefined ? {} : { dueDayAnchor: a.dueDayAnchor }),
  };
}

export function toStoredCardPurchase(p: CardPurchase): StoredCardPurchase {
  return {
    id: p.id,
    cardId: p.cardId,
    description: p.description,
    category: p.category ?? null,
    amount: p.amount.amount.toString(),
    currency: p.amount.currency,
    installments: p.installments,
    purchaseDate: p.purchaseDate.toISOString(),
    firstDueDate: p.firstDueDate.toISOString(),
    monthlyRatePpm: p.monthlyRatePpm,
    paidInstallments: p.paidInstallments,
    closedOn: p.closedOn?.toISOString() ?? null,
    dueDayAnchor: p.dueDayAnchor ?? null,
    commission: p.commission.isZero() ? null : p.commission.amount.toString(),
    ...(p.adjustment ? { adjustment: toStoredAdjustment(p.adjustment) } : {}),
  };
}

export function toCardPurchase(row: StoredCardPurchase): CardPurchase {
  return CardPurchase.create({
    id: row.id,
    cardId: row.cardId,
    description: row.description,
    category: row.category ?? undefined,
    amount: Money.of(BigInt(row.amount), row.currency),
    installments: row.installments,
    purchaseDate: parseDay(row.purchaseDate),
    firstDueDate: parseDay(row.firstDueDate),
    monthlyRatePpm: row.monthlyRatePpm,
    paidInstallments: row.paidInstallments,
    closedOn: row.closedOn ? parseDay(row.closedOn) : undefined,
    dueDayAnchor: row.dueDayAnchor ?? undefined,
    commission: row.commission ? Money.of(BigInt(row.commission), row.currency) : undefined,
    adjustment: row.adjustment ? toAdjustment(row.adjustment, row.currency) : undefined,
  });
}

function toStoredAllocation(a: Allocation): StoredAllocation {
  if (a.kind === 'INSTALLMENT') return { kind: a.kind, purchaseId: a.purchaseId, number: a.number, interest: a.interest.amount.toString(), capital: a.capital.amount.toString() };
  if (a.kind === 'EXTRA') return { kind: a.kind, purchaseId: a.purchaseId, capital: a.capital.amount.toString() };
  if (a.kind === 'COMMISSION') return { kind: a.kind, purchaseId: a.purchaseId, amount: a.amount.amount.toString() };
  return { kind: a.kind, month: a.month, amount: a.amount.amount.toString() };
}

function toAllocation(a: StoredAllocation, currency: string): Allocation {
  const money = (v: string) => Money.of(BigInt(v), currency);
  if (a.kind === 'INSTALLMENT') return { kind: a.kind, purchaseId: a.purchaseId, number: a.number, interest: money(a.interest), capital: money(a.capital) };
  if (a.kind === 'EXTRA') return { kind: a.kind, purchaseId: a.purchaseId, capital: money(a.capital) };
  if (a.kind === 'COMMISSION') return { kind: a.kind, purchaseId: a.purchaseId, amount: money(a.amount) };
  return { kind: a.kind, month: a.month, amount: money(a.amount) };
}

export function toStoredCardPayment(p: CardPayment): StoredCardPayment {
  return {
    id: p.id,
    cardId: p.cardId,
    seq: p.seq,
    paidOn: p.paidOn.toISOString(),
    fromAccountId: p.fromAccountId,
    total: p.total.amount.toString(),
    currency: p.total.currency,
    extraMode: p.extraMode ?? null,
    allocations: p.allocations.map(toStoredAllocation),
    transactionIds: [...p.transactionIds],
  };
}

/** Lee un pago guardado validando sus invariantes (el reparto suma exactamente el total). */
export function toCardPayment(row: StoredCardPayment): CardPayment {
  return createCardPayment({
    id: row.id,
    cardId: row.cardId,
    seq: row.seq,
    paidOn: parseDay(row.paidOn),
    fromAccountId: row.fromAccountId,
    total: Money.of(BigInt(row.total), row.currency),
    extraMode: row.extraMode ?? undefined,
    allocations: row.allocations.map((a) => toAllocation(a, row.currency)),
    transactionIds: row.transactionIds,
  });
}

export const isAccountType = (v: unknown): v is AccountType => ACCOUNT_TYPES.includes(v as AccountType);
export const isFrequency = (v: unknown): v is Frequency => FREQUENCIES.includes(v as Frequency);
