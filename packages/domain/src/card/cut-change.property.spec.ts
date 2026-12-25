import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { cutBefore, dueAfter, nextPaymentDate } from './billing-cycle';
import { cardDebtWithPayments } from './card-due';
import { cardFeesDue } from './card-commitments';
import { changeDay, history, load, otherDay, payOn, randomCard } from './card-history.fixtures';
import { CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { fixedRandom, randomPaymentAmount } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { firstBreakingPayment } from './cut-change';
import { fixedCut } from './cut-schedule';
import { firstDueDateFor } from './installments';
import { purchaseSchedule } from './purchase-schedule';

const cop = (n: bigint) => Money.of(n, 'COP');
const BEGINNING = new Date(Date.UTC(2000, 0, 1));
const iso = (date: Date) => date.toISOString().slice(0, 10);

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
