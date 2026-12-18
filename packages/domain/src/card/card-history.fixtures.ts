import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { dueAfter, nextPaymentDate } from './billing-cycle';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardSnapshot } from './card-due';
import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { FixedRandom, nextPaymentDay, randomPaymentAmount } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { CardFee, CreditCard } from './credit-card';
import { firstDueDateFor } from './installments';
import { extraModeFor, paymentPreview } from './payment-allocation';
import { purchaseSchedule } from './purchase-schedule';
import { StatementAdjustment } from './statement-adjustment';

/* Historias al azar de una tarjeta con corte: compras, pagos, plata de más y una compra cuadrada con el extracto. */

const cop = (n: bigint) => Money.of(n, 'COP');
const AMOUNTS = [1n, 71n, 350_000n, 1_200_000n, 9_007_199_254_740_993n];
const COUNTS = [1, 2, 3, 12, 36];
const RATES = [0, 1, 20_000, 100_000];

export const otherDay = (r: FixedRandom, ...not: number[]): number => {
  let day = Number(r.next(31n)) + 1;
  while (not.includes(day)) day = (day % 31) + 1;
  return day;
};

/** Tarjeta con corte, manejo al azar y de 1 a 3 compras de enero de 2026. */
export function randomCard(r: FixedRandom): { card: CreditCard; purchases: CardPurchase[] } {
  // Un tercio con pago a fin de mes (29 a 31): ahí dos fechas de pago pueden compartir corte y otras quedarse sin él.
  const dueDay = r.next(3n) === 0n ? 29 + Number(r.next(3n)) : Number(r.next(31n)) + 1;
  const cutDay = otherDay(r, dueDay);
  const fees: CardFee[] = [{ kind: 'NONE' }, { kind: 'FIXED_MONTHLY', amount: cop(26_000n) }, { kind: 'ON_MOVEMENT', amount: cop(9_900n) }];
  const card = CreditCard.create({ id: 'c1', name: 'Visa', dueDay, cutDay, paymentAccountId: 'a1', fee: r.pick(fees), feeStartMonth: '2026-01' });
  const purchases = Array.from({ length: Number(r.next(3n)) + 1 }, (_, i) => {
    const purchaseDate = new Date(Date.UTC(2026, Number(r.next(2n)), Number(r.next(28n)) + 1));
    const amount = r.pick(AMOUNTS);
    const installments = r.pick(COUNTS);
    return CardPurchase.create({
      id: `p${i}`,
      cardId: 'c1',
      description: 'Compra',
      amount: cop(amount),
      commission: r.next(3n) === 0n ? cop(r.next(amount + 1n)) : undefined,
      installments,
      monthlyRatePpm: r.pick(RATES),
      purchaseDate,
      firstDueDate: firstDueDateFor(purchaseDate, dueDay, cutDay),
      paidInstallments: 0,
      dueDayAnchor: dueDay,
    });
  });
  return { card, purchases };
}

/** Paga con el reparto de la app (lo que pase de lo debido va como adelanto). */
export function payOn(card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, amount: bigint): void {
  if (amount <= 0n) return;
  const { allocations } = paymentPreview(card, purchases, payments, on, cop(amount));
  const seq = payments.length + 1;
  payments.push(createCardPayment({ id: `x${seq}`, cardId: 'c1', seq, paidOn: on, fromAccountId: 'a1', total: cop(amount), allocations, transactionIds: [], ...extraModeFor(allocations) }));
}

/**
 * A veces, un pago guardado a mano con solo plata de más (1 peso de capital) en una compra que aún debe, con el modo de
 * las versiones anteriores (acortar o bajar cuotas). Si con el corte de siempre no se puede abrir, no se guarda.
 */
function maybeHandExtra(r: FixedRandom, card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, tally: { handExtra: number }): void {
  if (r.next(4n) !== 0n) return;
  const owing = purchases.filter((p) => !p.isClosed && purchaseSchedule(p, payments, card.cuts, on, card.dueDay).reduce((sum, row) => sum + row.capitalDue.amount - row.capitalPaid.amount, 0n) >= 2n);
  if (owing.length === 0) return;
  const target = r.pick(owing);
  const seq = payments.length + 1;
  const extraMode = r.pick(['SHORTEN', 'LOWER'] as const);
  payments.push(createCardPayment({ id: `h${seq}`, cardId: 'c1', seq, paidOn: on, fromAccountId: 'a1', total: cop(1n), allocations: [{ kind: 'EXTRA', purchaseId: target.id, capital: cop(1n) }], transactionIds: [], extraMode }));
  try {
    load(card, purchases, payments, on);
    tally.handExtra++;
  } catch {
    payments.pop();
  }
}

/** Ajuste al azar, como si se copiara del extracto de la próxima fecha de pago. */
function randomAdjustment(r: FixedRandom, card: CreditCard, on: Date, afterSeq: number): StatementAdjustment {
  const dueDate = nextPaymentDate(on, card.dueDay);
  const balance = r.pick([0n, 7n, r.next(5_000_000n) + 1n]);
  const capital = r.pick([0n, 1n, r.next(2_000_000n)]);
  const interest = r.pick([0n, r.next(90_000n)]);
  const remaining = balance === 0n ? 0 : Number(r.next(36n)) + 1;
  const somethingOwed = balance + capital + interest > 0n;
  return { madeOn: on, afterSeq, dueDate, capital: cop(somethingOwed ? capital : 1n), interest: cop(interest), balance: cop(balance), remaining, nextDueDate: dueAfter(dueDate, card.dueDay) };
}

/** Pagos al azar y, a veces, una compra cuadrada con el extracto en medio. Devuelve las compras como quedaron. */
export function history(r: FixedRandom, card: CreditCard, start: CardPurchase[], payments: CardPayment[], tally: { handExtra: number }): { purchases: CardPurchase[]; last: Date } {
  let purchases = start;
  let on = new Date(Date.UTC(2026, 1, 1));
  const adjustAt = r.next(2n) === 0n ? Number(r.next(5n)) : -1;
  for (let k = 0; k < 5; k++) {
    on = nextPaymentDay(r, on);
    if (k === adjustAt) {
      const open = purchases.filter((p) => !p.isClosed);
      const target = open.length > 0 ? r.pick(open) : undefined;
      if (target) {
        const adjustment = randomAdjustment(r, card, on, payments.length);
        purchases = purchases.map((p) => (p.id === target.id ? p.adjust(adjustment) : p));
      }
    }
    const statement = cardStatement(card, purchases, payments, on);
    if (statement.totalPayment.amount > 0n) payOn(card, purchases, payments, on, randomPaymentAmount(r, statement.minimumPayment.amount, statement.totalPayment.amount));
    maybeHandExtra(r, card, purchases, payments, on, tally);
  }
  return { purchases, last: on };
}

/** Día del cambio: después del último pago, a veces junto a un corte; de vez en cuando antes del último pago (reloj atrasado). */
export function changeDay(r: FixedRandom, card: CreditCard, last: Date): Date {
  const choice = r.next(10n);
  if (choice === 0n) return addDaysUTC(last, -Number(r.next(30n)) - 1);
  if (choice < 5n) return addDaysUTC(last, Number(r.next(45n)));
  const cut = card.cuts!.cutOnOrAfter(last);
  const day = addDaysUTC(cut, Number(r.next(3n)) - 1);
  return day.getTime() < last.getTime() ? last : day;
}

/** Todo lo que calcula la app al abrir la tarjeta, varios días desde `from`. */
export function load(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], from: Date): void {
  cardDebtWithPayments([card], purchases, payments);
  cardCommitmentsWithPayments([card], purchases, payments, from, addDaysUTC(from, 400));
  for (const days of [0, 1, 17, 45, 90]) {
    const on = addDaysUTC(from, days);
    cardSnapshot(card, purchases, payments, on);
    cardStatement(card, purchases, payments, on);
  }
}
