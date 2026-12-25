import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { dueAfter, nextPaymentDate } from './billing-cycle';
import { cardSnapshot } from './card-due';
import { CardPayment, createCardPayment } from './card-payment';
import { fixedRandom, FixedRandom, nextPaymentDay, randomCardScenario, randomPaymentAmount } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { CardPurchase } from './card-purchase';
import { paymentPreview } from './payment-allocation';
import { purchaseSchedule } from './purchase-schedule';
import { StatementAdjustment } from './statement-adjustment';

const cop = (n: bigint) => Money.of(n, 'COP');

/** Paga el monto dado el día `on` con el reparto de la app y lo agrega a `payments`. */
function payOn(card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, amount: bigint): void {
  if (amount <= 0n) return;
  const { allocations, extraMode } = paymentPreview(card, purchases, payments, on, cop(amount));
  const seq = payments.length + 1;
  payments.push(createCardPayment({ id: `x${seq}`, cardId: 'c1', seq, paidOn: on, fromAccountId: 'a1', total: cop(amount), extraMode, allocations, transactionIds: [] }));
}

/** Ajuste al azar, como si se copiara del extracto de la próxima fecha de pago. */
function randomAdjustment(r: FixedRandom, card: CreditCard, on: Date, afterSeq: number): StatementAdjustment {
  const dueDate = nextPaymentDate(on, card.dueDay);
  const balance = r.pick([0n, 1n, 7n, r.next(5_000_000n) + 1n]);
  const capital = r.pick([0n, 1n, r.next(2_000_000n)]);
  const interest = r.pick([0n, r.next(90_000n)]);
  const remaining = balance === 0n ? 0 : Number(r.next(72n)) + 1;
  let nextDueDate = dueAfter(dueDate, card.dueDay);
  if (r.next(4n) === 0n) nextDueDate = dueAfter(nextDueDate, card.dueDay);
  const somethingOwed = balance + capital + interest > 0n;
  return {
    madeOn: on,
    afterSeq,
    dueDate,
    capital: cop(somethingOwed ? capital : 1n),
    interest: cop(interest),
    balance: cop(balance),
    remaining,
    nextDueDate,
  };
}

describe('propiedades de una compra cuadrada', () => {
  const r = fixedRandom(97531n);

  it.each(Array.from({ length: 250 }, (_, i) => i))('escenario %i', () => {
    const { card, purchases } = randomCardScenario(r);
    const payments: CardPayment[] = [];
    let on = new Date(Date.UTC(2026, 1, 1));
    for (let k = Number(r.next(4n)); k > 0; k--) {
      on = nextPaymentDay(r, on);
      const max = cardStatement(card, purchases, payments, on).totalPayment.amount;
      const due = cardStatement(card, purchases, payments, on).minimumPayment.amount;
      if (max > 0n) payOn(card, purchases, payments, on, randomPaymentAmount(r, due, max));
    }
    on = addDaysUTC(on, Number(r.next(20n)));

    const target = r.pick(purchases.filter((p) => !p.isClosed));
    const adjustment = randomAdjustment(r, card, on, payments.length);
    const adjusted = purchases.map((p) => (p.id === target.id ? p.adjust(adjustment) : p));

    // El capital nuevo suma lo que cobra el extracto más el saldo, y ninguna cifra es negativa.
    const schedule = purchaseSchedule(adjusted.find((p) => p.id === target.id)!, payments, card.cutDay, on, card.dueDay);
    const capital = schedule.reduce((a, row) => a + row.capitalDue.amount, 0n);
    expect(capital).toBe(adjustment.capital.amount + adjustment.balance.amount);
    for (const row of schedule) {
      expect(row.capitalDue.isNegative() || row.interestDue.isNegative() || row.remaining.isNegative()).toBe(false);
    }

    // Pagar el mínimo del extracto el día límite no deja nada vencido.
    const dueDate = adjustment.dueDate;
    payOn(card, adjusted, payments, dueDate, cardStatement(card, adjusted, payments, dueDate).minimumPayment.amount);
    const overdue = cardSnapshot(card, adjusted, payments, addDaysUTC(dueDate, 1)).due.filter((i) => i.overdue);
    expect(overdue).toEqual([]);
  });
});
