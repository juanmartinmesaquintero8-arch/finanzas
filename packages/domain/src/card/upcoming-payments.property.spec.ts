import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { nextPaymentDate } from './billing-cycle';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardDue } from './card-due';
import { changeDay, history, otherDay, randomCard } from './card-history.fixtures';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { fixedRandom, randomCardScenario } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import type { CreditCard } from './credit-card';
import { firstBreakingPayment } from './cut-change';
import { firstDueDateFor } from './installments';
import { paymentsByMonth, upcomingPayments } from './upcoming-payments';

const total = (xs: readonly Money[]): bigint => xs.reduce((a, m) => a + m.amount, 0n);
const iso = (date: Date) => date.toISOString().slice(0, 10);

const CASES = 500;
const tally = { days: 0, closed: 0, open: 0, overdue: 0, adjusted: 0, partial: 0, extra: 0, cutChanged: 0, newPurchase: 0, monthlyFee: 0, movementFee: 0, commission: 0, noCut: 0 };

/** Lo que se exige cualquier día, contra los cálculos que la app ya usaba. */
function check(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): void {
  const result = upcomingPayments(card, purchases, payments, on);
  const next = nextPaymentDate(on, card.dueDay);
  tally.days++;

  // Cada pago suma exacto sus líneas, ninguna en cero, y va en una fecha de pago de la tarjeta, en orden.
  // Una sola comprobación por día: una por cifra de cada pago son cientos de miles.
  expect(
    result.map((p) => ({
      total: total(p.lines.map((l) => l.amount)),
      overdue: total(p.lines.filter((l) => l.overdue).map((l) => l.amount)),
      positive: p.lines.every((l) => l.amount.isPositive()),
      dueDate: nextPaymentDate(p.dueDate, card.dueDay),
    })),
  ).toEqual(result.map((p) => ({ total: p.total.amount, overdue: p.overdue.amount, positive: true, dueDate: p.dueDate })));
  expect(result.map((p) => p.dueDate.getTime())).toEqual([...new Set(result.map((p) => p.dueDate.getTime()))].sort((a, b) => a - b));

  // El capital de todos los meses es la deuda de la tarjeta.
  const capital = result.flatMap((p) => p.lines.filter((l) => l.kind === 'CAPITAL').map((l) => l.amount));
  expect(total(capital)).toBe(cardDebtWithPayments([card], purchases, payments).amount);

  // Lo vencido está completo y solo en el primer pago.
  const due = cardDue(card, purchases, payments, on);
  const overdue = total(due.filter((i) => i.overdue).map((i) => i.amount));
  expect(total(result.map((p) => p.overdue))).toBe(overdue);
  if (overdue > 0n) {
    expect(result[0].dueDate).toEqual(next);
    expect(result[0].overdue.amount).toBe(overdue);
    tally.overdue++;
  }

  // El próximo pago y el «Pago mínimo»: iguales con el extracto cortado; abierto, la diferencia es la que se dice.
  const { minimumPayment, period } = cardStatement(card, purchases, payments, on);
  const current = result.find((p) => p.dueDate.getTime() === next.getTime());
  if (period?.closed) {
    expect(current?.total.amount ?? 0n).toBe(minimumPayment.amount);
    tally.closed++;
  } else tally.open++;
  expect((current?.total.amount ?? 0n) - (current?.notInMinimum?.amount ?? 0n)).toBe(minimumPayment.amount);

  // Pago por pago, lo mismo que los compromisos de Inicio, agrupados por fecha de pago de la tarjeta.
  const last = result.at(-1)?.dueDate ?? next;
  const expected = new Map<string, bigint>();
  for (const c of cardCommitmentsWithPayments([card], purchases, payments, on, last)) {
    const key = iso(nextPaymentDate(c.date, card.dueDay));
    expected.set(key, (expected.get(key) ?? 0n) + c.amount.amount);
  }
  expect(result.map((p) => [iso(p.dueDate), p.total.amount])).toEqual([...expected].sort(([a], [b]) => a.localeCompare(b)));

  // Por mes: la suma no cambia y no falta ningún mes en la mitad.
  const months = paymentsByMonth([{ cardId: card.id, payments: result }]);
  expect(total(months.map((m) => m.total))).toBe(total(result.map((p) => p.total)));
  const index = months.map((m) => Number(m.month.slice(0, 4)) * 12 + Number(m.month.slice(5, 7)));
  expect(index).toEqual(index.map((_, i) => index[0] + i));

  for (const l of result.flatMap((p) => p.lines)) {
    if (l.kind === 'COMMISSION') tally.commission++;
    if (l.kind === 'FEE') tally[card.fee.kind === 'ON_MOVEMENT' ? 'movementFee' : 'monthlyFee']++;
  }
}

describe('propiedades de los próximos pagos de una tarjeta', () => {
  const r = fixedRandom(20_261_218n);

  afterAll(() => {
    console.info(`próximos pagos: ${JSON.stringify(tally)}`);
    for (const [kind, count] of Object.entries(tally)) expect(count, kind).toBeGreaterThan(50);
  });

  it.each(Array.from({ length: CASES }, (_, i) => i))('historia %i: manejo, comisión, ajuste, plata de más, pagos parciales y cambio de corte', () => {
    const { card: first, purchases: start } = randomCard(r);
    const payments: CardPayment[] = [];
    const { purchases: before, last } = history(r, first, start, payments, { handExtra: 0 });
    let purchases = before;
    let card = first;
    let from = last;
    if (r.next(2n) === 0n) {
      const change = changeDay(r, card, last);
      const next = card.withCutDay(otherDay(r, card.dueDay, card.cutDay!), change);
      if (change.getTime() >= last.getTime() && !firstBreakingPayment(next, purchases, payments, change)) {
        card = next;
        from = change;
        tally.cutChanged++;
      }
    }
    if (r.next(2n) === 0n) {
      // Una compra de ese mismo día: con manejo por movimiento, causa el de su ciclo.
      const count = Number(r.next(3n)) + 1;
      const bought = CardPurchase.create({ id: 'nueva', cardId: 'c1', description: 'Nueva', amount: Money.of(50_001n, 'COP'), installments: count, monthlyRatePpm: 20_000, purchaseDate: from, firstDueDate: firstDueDateFor(from, card.dueDay, card.cuts), paidInstallments: 0, dueDayAnchor: card.dueDay });
      purchases = [...purchases, r.next(4n) === 0n ? bought.close(from) : bought];
      tally.newPurchase++;
    }
    if (purchases.some((p) => p.adjustment)) tally.adjusted++;
    if (payments.some((p) => p.extraMode)) tally.extra++;
    if (payments.length > 0 && cardDue(card, purchases, payments, from).length > 0) tally.partial++;
    for (const days of [0, 1, 9, 17, 30, 75]) check(card, purchases, payments, addDaysUTC(from, days));
  }, 20_000);

  it.each(Array.from({ length: 200 }, (_, i) => i))('tarjeta sin pagos %i, con o sin día de corte', () => {
    const { card, purchases } = randomCardScenario(r);
    if (card.cutDay === undefined) tally.noCut++;
    for (const days of [30, 45, 70, 200]) check(card, purchases, [], addDaysUTC(new Date(Date.UTC(2026, 0, 1)), days));
  }, 20_000);
});
