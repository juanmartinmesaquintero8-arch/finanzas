import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { cutBefore, dueAfter, nextPaymentDate } from './billing-cycle';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardSnapshot } from './card-due';
import { cardFeesDue } from './card-commitments';
import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { fixedRandom, FixedRandom, nextPaymentDay, randomPaymentAmount } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { CardFee, CreditCard } from './credit-card';
import { firstBreakingPayment } from './cut-change';
import { fixedCut } from './cut-schedule';
import { firstDueDateFor } from './installments';
import { extraModeFor, paymentPreview } from './payment-allocation';
import { purchaseSchedule } from './purchase-schedule';
import { StatementAdjustment } from './statement-adjustment';

const cop = (n: bigint) => Money.of(n, 'COP');
const AMOUNTS = [1n, 71n, 350_000n, 1_200_000n, 9_007_199_254_740_993n];
const COUNTS = [1, 2, 3, 12, 36];
const RATES = [0, 1, 20_000, 100_000];
const BEGINNING = new Date(Date.UTC(2000, 0, 1));

const otherDay = (r: FixedRandom, ...not: number[]): number => {
  let day = Number(r.next(31n)) + 1;
  while (not.includes(day)) day = (day % 31) + 1;
  return day;
};

/** Tarjeta con corte, manejo al azar y de 1 a 3 compras de enero de 2026. */
function randomCard(r: FixedRandom): { card: CreditCard; purchases: CardPurchase[] } {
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
function payOn(card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, amount: bigint): void {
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
function history(r: FixedRandom, card: CreditCard, start: CardPurchase[], payments: CardPayment[], tally: { handExtra: number }): { purchases: CardPurchase[]; last: Date } {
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
function changeDay(r: FixedRandom, card: CreditCard, last: Date): Date {
  const choice = r.next(10n);
  if (choice === 0n) return addDaysUTC(last, -Number(r.next(30n)) - 1);
  if (choice < 5n) return addDaysUTC(last, Number(r.next(45n)));
  const cut = card.cuts!.cutOnOrAfter(last);
  const day = addDaysUTC(cut, Number(r.next(3n)) - 1);
  return day.getTime() < last.getTime() ? last : day;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

/** Todo lo que calcula la app al abrir la tarjeta, varios días desde `from`. */
function load(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], from: Date): void {
  cardDebtWithPayments([card], purchases, payments);
  cardCommitmentsWithPayments([card], purchases, payments, from, addDaysUTC(from, 400));
  for (const days of [0, 1, 17, 45, 90]) {
    const on = addDaysUTC(from, days);
    cardSnapshot(card, purchases, payments, on);
    cardStatement(card, purchases, payments, on);
  }
}

describe('propiedades de cambiar el día de corte de una tarjeta con pagos', () => {
  const r = fixedRandom(424242n);
  const tally = { cases: 0, refused: 0, withPayments: 0, adjusted: 0, earlierCut: 0, endOfMonth: 0, handExtra: 0, bankExtra: 0, multi: 0, earlierChanges: 0, newFee: 0 };

  afterAll(() => {
    // Casi todos los cambios deben pasar: un test que rechaza todo sería verde sin probar nada.
    console.info(`cambio de corte: ${tally.cases} casos, ${tally.withPayments} con pagos, ${tally.adjusted} con compra cuadrada, ${tally.earlierCut} a un corte más temprano, ${tally.endOfMonth} con pago del 29 al 31, ${tally.bankExtra} con plata de más del reparto, ${tally.handExtra} pagos de 1 peso de más a mano, ${tally.multi} con cambios anteriores (${tally.earlierChanges}), ${tally.newFee} cuotas por una compra nueva, ${tally.refused} rechazados`);
    expect(tally.cases).toBe(600);
    expect(tally.refused).toBeLessThan(tally.cases / 10);
    expect(tally.endOfMonth).toBeGreaterThan(150);
    expect(tally.bankExtra).toBeGreaterThan(50);
    expect(tally.handExtra).toBeGreaterThan(50);
    expect(tally.multi).toBeGreaterThan(200);
    expect(tally.newFee).toBeGreaterThan(30);
  });

  it.each(Array.from({ length: 600 }, (_, i) => i))('escenario %i', () => {
    const { card: first, purchases: start } = randomCard(r);
    const payments: CardPayment[] = [];
    const { purchases, last } = history(r, first, start, payments, tally);
    // A veces, uno o dos cambios antes del que se revisa, en días seguidos o con semanas de por medio.
    let card = first;
    let change = changeDay(r, card, last);
    for (let k = Number(r.next(3n)); k > 0; k--) {
      const next = card.withCutDay(otherDay(r, card.dueDay, card.cutDay!), change);
      if (firstBreakingPayment(next, purchases, payments, change)) break;
      card = next;
      tally.earlierChanges++;
      change = addDaysUTC(change, 1 + Number(r.next(40n)));
    }
    if (card.cutHistory.length > 0) tally.multi++;
    const newCut = otherDay(r, card.dueDay, card.cutDay!);
    const after = card.withCutDay(newCut, change);
    tally.cases++;
    if (payments.length > 0) tally.withPayments++;
    if (purchases.some((p) => p.adjustment)) tally.adjusted++;
    if (newCut < card.cutDay!) tally.earlierCut++;
    if (card.dueDay >= 29) tally.endOfMonth++;
    if (payments.some((p) => p.extraMode !== undefined && p.id.startsWith('x'))) tally.bankExtra++;

    const breaking = firstBreakingPayment(after, purchases, payments, change);
    if (breaking) {
      tally.refused++;
      // Deshaciendo desde el último hasta ese pago, la tarjeta vuelve a abrir.
      load(after, purchases, payments.filter((p) => p.seq < breaking.seq), change);
      return;
    }

    // Se puede abrir y calcular todo, sin una sola excepción.
    load(after, purchases, payments, change);

    // Lo ya cortado no cambia: corte, interés y capital de cada cuota cuyo corte pasó antes del cambio, y la deuda.
    expect(cardDebtWithPayments([after], purchases, payments)).toEqual(cardDebtWithPayments([card], purchases, payments));
    for (const p of purchases.filter((x) => !x.isClosed)) {
      const old = purchaseSchedule(p, payments, card.cuts, change, card.dueDay).filter((row) => row.cutDate.getTime() < change.getTime());
      const now = purchaseSchedule(p, payments, after.cuts, change, card.dueDay);
      const same = (rows: typeof old) => rows.map((row) => [row.number, iso(row.cutDate), row.interestDue.amount, row.capitalDue.amount]);
      expect(same(now.slice(0, old.length))).toEqual(same(old));
      // Ningún corte nuevo cae antes del cambio.
      for (const row of now.slice(old.length)) expect(row.cutDate.getTime()).toBeGreaterThanOrEqual(change.getTime());
    }

    // El día de cada pago anterior al cambio (con los pagos hasta ese día), un extracto que ya había cortado al cambiar
    // queda idéntico; uno que aún no, empieza igual y corta con el día nuevo.
    for (const p of payments.filter((x) => x.paidOn.getTime() < change.getTime())) {
      const upTo = payments.filter((x) => x.seq <= p.seq);
      const old = cardStatement(card, purchases, upTo, p.paidOn);
      const now = cardStatement(after, purchases, upTo, p.paidOn);
      if (old.period!.to.getTime() < change.getTime()) expect(now).toEqual(old);
      else expect(iso(now.period!.from)).toBe(iso(old.period!.from));
    }

    // El extracto abierto el día del cambio empieza igual que antes del cambio.
    const openOld = cardStatement(card, purchases, payments, change).period!;
    if (openOld.to.getTime() >= change.getTime()) {
      expect(iso(cardStatement(after, purchases, payments, change).period!.from)).toBe(iso(openOld.from));
    }

    // Desde el cambio, cada extracto empieza el día siguiente al corte del anterior (o lo repite, si dos fechas de pago
    // comparten corte a fin de mes), o empieza después del último corte viejo (a fin de mes puede no tener fecha de pago
    // propia), o es el de una tarjeta que siempre hubiera tenido el corte nuevo.
    const onlyNew = fixedCut(newCut);
    const lastOld = cutBefore(change, card.cutDay!);
    let due = nextPaymentDate(addDaysUTC(change, -100), card.dueDay);
    let previous = cardStatement(after, purchases, payments, due).period!;
    for (let k = 0; k < 12; k++) {
      due = dueAfter(due, card.dueDay);
      const period = cardStatement(after, purchases, payments, due).period!;
      expect(period.from.getTime()).toBeLessThanOrEqual(period.to.getTime());
      if (period.to.getTime() >= change.getTime()) {
        const shown = [iso(period.from), iso(period.to)];
        const allowed = [
          [iso(addDaysUTC(previous.to, 1)), iso(period.to)],
          [iso(previous.from), iso(previous.to)],
          [iso(addDaysUTC(lastOld, 1)), iso(period.to)],
          [iso(addDaysUTC(onlyNew.previousCut(due), 1)), iso(onlyNew.cutForDue(due))],
        ];
        expect(allowed).toContainEqual(shown);
      }
      previous = period;
    }

    // Una cuota de manejo por mes, y las ya vencidas antes del cambio siguen igual.
    const horizon = addDaysUTC(change, 400);
    const fees = cardFeesDue(after, purchases, BEGINNING, horizon);
    expect(new Set(fees.map((f) => f.month)).size).toBe(fees.length);
    const pastOf = (list: typeof fees) => list.filter((f) => f.dueDate.getTime() < change.getTime()).map((f) => [f.month, iso(f.dueDate)]);
    expect(pastOf(fees)).toEqual(pastOf(cardFeesDue(card, purchases, BEGINNING, horizon)));

    // Una compra nueva después del cambio nunca agrega una cuota de manejo a un extracto que ya cortó ese día.
    const bought = addDaysUTC(change, Number(r.next(60n)));
    const extra = CardPurchase.create({ id: 'nueva', cardId: 'c1', description: 'Compra', amount: cop(50_000n), installments: 1, monthlyRatePpm: 0, purchaseDate: bought, firstDueDate: firstDueDateFor(bought, after.dueDay, after.cuts), paidInstallments: 0 });
    const without = new Set(fees.map((f) => f.month));
    for (const fee of cardFeesDue(after, [...purchases, extra], BEGINNING, horizon)) {
      if (without.has(fee.month)) continue;
      if (after.fee.kind === 'ON_MOVEMENT') tally.newFee++;
      expect(after.cuts!.cutForDue(fee.dueDate).getTime()).toBeGreaterThanOrEqual(bought.getTime());
    }

    // Y la tarjeta sigue funcionando: un pago más con el corte nuevo.
    const next = addDaysUTC(change.getTime() < last.getTime() ? last : change, Number(r.next(40n)));
    const statement = cardStatement(after, purchases, payments, next);
    if (statement.totalPayment.amount > 0n) {
      payOn(after, purchases, payments, next, randomPaymentAmount(r, statement.minimumPayment.amount, statement.totalPayment.amount));
      load(after, purchases, payments, next);
    }
  });
});
