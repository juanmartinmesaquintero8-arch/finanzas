import { Money } from '../money/money';
import { startOfDayUTC } from '../shared/date';
import { cycleMonthIndex, dateInMonth, feeDueDate, monthIndexOf, nextPaymentDate } from './billing-cycle';
import { cardSnapshot, feesOwed, PurchaseBalance } from './card-due';
import { billingMonthOf } from './card-commitments';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { CreditCard, YearMonth } from './credit-card';
import { uncountedRows } from './statement-adjustment';

/** Una línea de un próximo pago: el capital de una cuota, una comisión, los intereses (juntos) o un mes de manejo. */
export interface UpcomingLine {
  kind: 'CAPITAL' | 'COMMISSION' | 'INTEREST' | 'FEE';
  /** Lo que falta por pagar, siempre mayor que cero. */
  amount: Money;
  /** Su vencimiento ya pasó. Los intereses vencidos van en su propia línea. */
  overdue: boolean;
  /** Vencimiento propio; los intereses no lo llevan: juntan los de varias cuotas. */
  dueDate?: Date;
  purchaseId?: string;
  /** Descripción de la compra. */
  description?: string;
  /** Cuál cuota es y cuántas tiene la compra, como en la pantalla de la tarjeta. */
  installment?: { number: number; count: number };
  feeMonth?: YearMonth;
}

/** Lo que se paga en una fecha de pago de la tarjeta. */
export interface UpcomingPayment {
  dueDate: Date;
  /** Primero lo vencido; en cada grupo, capital por compra, comisiones, intereses y manejo. */
  lines: UpcomingLine[];
  /** Suma exacta de `lines`. */
  total: Money;
  /** La parte de `total` que ya venció: solo puede estar en la próxima fecha de pago. */
  overdue: Money;
  /** Solo en la próxima fecha de pago: lo que el «Pago mínimo» de hoy aún no trae porque no se ha facturado. */
  notInMinimum?: Money;
}

/** Antes de juntar los intereses, cada línea tiene su vencimiento. */
type DatedLine = UpcomingLine & { dueDate: Date };

const LINE_RANK: Record<UpcomingLine['kind'], number> = { CAPITAL: 0, COMMISSION: 1, INTEREST: 2, FEE: 3 };

const compareLines = (a: UpcomingLine, b: UpcomingLine): number =>
  Number(b.overdue) - Number(a.overdue) || LINE_RANK[a.kind] - LINE_RANK[b.kind] || (a.dueDate?.getTime() ?? 0) - (b.dueDate?.getTime() ?? 0);

/** Lo que falta de una compra abierta: cada cuota (capital e interés por separado) y su comisión. */
function purchaseLines({ purchase, schedule, commissionOwed }: PurchaseBalance, today: number): DatedLine[] {
  const skip = uncountedRows(purchase);
  const count = schedule.length - skip;
  const of = { purchaseId: purchase.id, description: purchase.description };
  const dated = (dueDate: Date) => ({ dueDate, overdue: dueDate.getTime() < today });
  const lines = schedule.flatMap((row): DatedLine[] => [
    { kind: 'CAPITAL', ...of, ...dated(row.dueDate), amount: row.capitalDue.subtract(row.capitalPaid), installment: { number: row.number - skip, count } },
    { kind: 'INTEREST', ...dated(row.dueDate), amount: row.interestDue.subtract(row.interestPaid) },
  ]);
  lines.push({ kind: 'COMMISSION', ...of, ...dated(purchase.firstDueDate), amount: commissionOwed });
  return lines.filter((l) => l.amount.isPositive());
}

/**
 * Hasta qué fecha se muestran cuotas de manejo. La de todos los meses, hasta el último pago con cuotas (`lastPayment`):
 * no tiene fin y no puede crear meses por sí sola. La de movimiento, hasta la última compra ya hecha, que la causa
 * aunque ya no deba cuotas.
 */
function lastFeeDate(card: CreditCard, purchases: readonly CardPurchase[], lastPayment: Date): Date {
  if (card.fee.kind !== 'ON_MOVEMENT' || purchases.length === 0) return lastPayment;
  const latest = new Date(purchases.reduce((max, p) => Math.max(max, p.purchaseDate.getTime()), 0));
  const month = card.cuts === undefined ? monthIndexOf(latest) : cycleMonthIndex(latest, card.cuts);
  const due = feeDueDate(month, card.dueDay, card.cuts);
  return due.getTime() > lastPayment.getTime() ? due : lastPayment;
}

/** Junta en una línea los intereses vencidos y en otra los demás. */
function mergeInterest(lines: readonly UpcomingLine[], currency: string): UpcomingLine[] {
  const merged = [true, false].map((overdue): UpcomingLine => {
    const parts = lines.filter((l) => l.kind === 'INTEREST' && l.overdue === overdue);
    return { kind: 'INTEREST', overdue, amount: Money.sum(parts.map((l) => l.amount), currency) };
  });
  return [...lines.filter((l) => l.kind !== 'INTEREST'), ...merged.filter((l) => l.amount.isPositive())];
}

/**
 * Lo que se calcula pagar en cada fecha de pago de la tarjeta, desde la próxima hasta la última cuota conocida. Es un
 * estimado: supone pagar a tiempo y no cuenta compras futuras. Las fechas sin nada por pagar no aparecen.
 * Cada cuota va en la fecha de pago de la tarjeta que la recoge (`nextPaymentDate`), como en el pago mínimo; lo vencido,
 * en la próxima. Con el extracto ya cortado, ese próximo pago es el «Pago mínimo»; si no, `notInMinimum` es la diferencia.
 * `on` es el día calendario de Colombia (America/Bogota) como fecha UTC a medianoche.
 */
export function upcomingPayments(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): UpcomingPayment[] {
  const today = startOfDayUTC(on);
  const next = nextPaymentDate(today, card.dueDay);
  const own = purchases.filter((p) => p.cardId === card.id);
  const ownPayments = payments.filter((p) => p.cardId === card.id);
  const { due, balances } = cardSnapshot(card, own, ownPayments, today);

  // Muchas cuotas vencen el mismo día: la fecha de pago que las recoge se calcula una vez por día.
  const collectedOn = new Map<number, number>();
  const paymentDateOf = (dueDate: Date): number => {
    const day = dueDate.getTime();
    const known = collectedOn.get(day) ?? nextPaymentDate(dueDate, card.dueDay).getTime();
    collectedOn.set(day, known);
    return known;
  };
  const byDate = new Map<number, DatedLine[]>();
  const add = (line: DatedLine): void => {
    const date = line.overdue ? next.getTime() : paymentDateOf(line.dueDate);
    const list = byDate.get(date);
    if (list) list.push(line);
    else byDate.set(date, [line]);
  };
  const oldestFirst = [...balances].sort(
    (a, b) => a.purchase.purchaseDate.getTime() - b.purchase.purchaseDate.getTime() || a.purchase.id.localeCompare(b.purchase.id),
  );
  for (const balance of oldestFirst) purchaseLines(balance, today.getTime()).forEach(add);

  const lastPayment = new Date(Math.max(next.getTime(), ...byDate.keys()));
  for (const fee of feesOwed(card, own, ownPayments, lastFeeDate(card, own, lastPayment))) {
    add({ kind: 'FEE', feeMonth: fee.month, dueDate: fee.dueDate, amount: fee.amount, overdue: fee.dueDate.getTime() < today.getTime() });
  }

  return [...byDate]
    .sort(([a], [b]) => a - b)
    .map(([time, all]) => {
      const currency = all[0].amount.currency;
      const lines = mergeInterest(all, currency).sort(compareLines);
      const total = Money.sum(lines.map((l) => l.amount), currency);
      const payment: UpcomingPayment = { dueDate: new Date(time), lines, total, overdue: Money.sum(lines.filter((l) => l.overdue).map((l) => l.amount), currency) };
      if (time === next.getTime()) payment.notInMinimum = total.subtract(Money.sum(due.map((i) => i.amount), currency));
      return payment;
    });
}

/** Lo que se calcula pagar en un mes calendario entre varias tarjetas. */
export interface PaymentMonth {
  month: YearMonth;
  total: Money;
  overdue: Money;
  /** Las tarjetas con algo por pagar ese mes, por fecha de pago; vacío en un mes sin pagos. */
  cards: { cardId: string; payment: UpcomingPayment }[];
}

/**
 * Los próximos pagos de una o varias tarjetas por mes (el de su fecha de pago), del primero al último con algo por pagar.
 * Los meses de la mitad sin pagos aparecen en cero, para que cada mes ocupe su lugar.
 */
export function paymentsByMonth(cards: readonly { cardId: string; payments: readonly UpcomingPayment[] }[]): PaymentMonth[] {
  const byMonth = new Map<number, PaymentMonth['cards']>();
  for (const { cardId, payments } of cards) {
    for (const payment of payments) {
      const month = monthIndexOf(payment.dueDate);
      const list = byMonth.get(month);
      if (list) list.push({ cardId, payment });
      else byMonth.set(month, [{ cardId, payment }]);
    }
  }
  if (byMonth.size === 0) return [];
  const first = Math.min(...byMonth.keys());
  const last = Math.max(...byMonth.keys());
  const currency = byMonth.get(first)![0].payment.total.currency;
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const inMonth = [...(byMonth.get(first + i) ?? [])].sort((a, b) => a.payment.dueDate.getTime() - b.payment.dueDate.getTime());
    return {
      month: billingMonthOf(dateInMonth(0, first + i, 1)),
      total: Money.sum(inMonth.map((c) => c.payment.total), currency),
      overdue: Money.sum(inMonth.map((c) => c.payment.overdue), currency),
      cards: inMonth,
    };
  });
}
