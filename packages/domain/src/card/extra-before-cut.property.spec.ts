import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { dueAfter, nextPaymentDate } from './billing-cycle';
import { Allocation, CardPayment, createCardPayment, ExtraMode } from './card-payment';
import { maxPayment } from './card-due';
import { CardPurchase } from './card-purchase';
import { fixedRandom, FixedRandom, nextPaymentDay, randomCardScenario, randomPaymentAmount } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
// Los datos los genera el reparto de la versión puente: así son los pagos que ya están guardados en los teléfonos.
import { paymentPreview } from './bridge-allocation.fixtures';
import { purchaseSchedule } from './purchase-schedule';
import { StatementAdjustment } from './statement-adjustment';

/**
 * Huella de todas las cifras de 1.000 tarjetas al azar, con pagos repartidos con la regla de hoy (incluido EXTRA con
 * SHORTEN y LOWER) y compras cuadradas con el extracto. La huella se tomó con el código anterior a permitir abonos con
 * interés aún abierto; si cambia una sola cifra (o un error), cambia la huella.
 */
const CASES = 1_000;
const DIGEST = '9477545e6d744e623d5d10395d249daecbf0cd70af6957823c5c780a0928dba3';

const cop = (n: bigint) => Money.of(n, 'COP');

const sumOf = (xs: readonly Allocation[]) =>
  xs.reduce((a, x) => a + (x.kind === 'INSTALLMENT' ? x.interest.amount + x.capital.amount : x.kind === 'EXTRA' ? x.capital.amount : x.amount.amount), 0n);

function push(payments: CardPayment[], on: Date, allocations: Allocation[], extraMode?: ExtraMode): void {
  const seq = payments.length + 1;
  payments.push(createCardPayment({ id: `x${seq}`, cardId: 'c1', seq, paidOn: on, fromAccountId: 'a1', total: cop(sumOf(allocations)), allocations, extraMode, transactionIds: [] }));
}

/** Pago con el reparto de la versión puente (que nunca produce EXTRA). */
function payOn(card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, amount: bigint): void {
  if (amount <= 0n) return;
  push(payments, on, paymentPreview(card, purchases, payments, on, cop(amount)).allocations);
}

/**
 * Pago con plata de más como los guardaba la app antes (EXTRA con SHORTEN o LOWER): paga todo lo debido con el reparto
 * de hoy y abona de más a una compra cuyas cuotas tocadas quedan todas pagadas por completo, como exigía entonces.
 * Si ninguna compra sirve, paga solo lo debido. Devuelve si hubo EXTRA.
 */
function payWithExtra(r: FixedRandom, card: CreditCard, purchases: readonly CardPurchase[], payments: CardPayment[], on: Date, due: bigint): ExtraMode | undefined {
  const allocations = paymentPreview(card, purchases, payments, on, cop(due)).allocations;
  const probe = [...payments];
  push(probe, on, allocations);
  const candidates = purchases
    .filter((p) => !p.isClosed)
    .map((p) => ({ p, rows: purchaseSchedule(p, probe, card.cutDay, on, card.dueDay) }))
    .filter(({ rows }) => {
      const last = rows.reduce((k, s, i) => (s.capitalPaid.isPositive() || s.interestPaid.isPositive() ? i : k), -1);
      return rows.slice(0, last + 1).every((s) => s.capitalPaid.equals(s.capitalDue) && s.interestPaid.equals(s.interestDue)) && rows.slice(last + 1).some((s) => s.capitalDue.amount > 1n);
    });
  if (candidates.length === 0) {
    push(payments, on, allocations);
    return undefined;
  }
  const { p, rows } = r.pick(candidates);
  const last = rows.reduce((k, s, i) => (s.capitalPaid.isPositive() || s.interestPaid.isPositive() ? i : k), -1);
  const ahead = rows.slice(last + 1).reduce((a, s) => a + s.capitalDue.amount, 0n);
  const mode = r.pick(['SHORTEN', 'LOWER'] as const);
  push(payments, on, [...allocations, { kind: 'EXTRA', purchaseId: p.id, capital: cop(r.next(ahead - 1n) + 1n) }], mode);
  return mode;
}

function randomAdjustment(r: FixedRandom, card: CreditCard, on: Date, afterSeq: number): StatementAdjustment {
  const dueDate = nextPaymentDate(on, card.dueDay);
  const balance = r.pick([0n, 1n, 7n, r.next(5_000_000n) + 1n]);
  const capital = r.pick([0n, 1n, r.next(2_000_000n)]);
  const interest = r.pick([0n, r.next(90_000n)]);
  const remaining = balance === 0n ? 0 : Number(r.next(72n)) + 1;
  const somethingOwed = balance + capital + interest > 0n;
  return { madeOn: on, afterSeq, dueDate, capital: cop(somethingOwed ? capital : 1n), interest: cop(interest), balance: cop(balance), remaining, nextDueDate: dueAfter(dueDate, card.dueDay) };
}

let failures = 0;

/** Cifras de cada cuota de cada compra el día `on`, o el error si no carga. */
function figures(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): string {
  return purchases
    .filter((p) => !p.isClosed)
    .map((p) => {
      try {
        return purchaseSchedule(p, payments, card.cutDay, on, card.dueDay)
          .map((s) => [s.number, s.capitalDue.amount, s.interestDue.amount, s.capitalPaid.amount, s.interestPaid.amount, s.remaining.amount, s.capitalAdvanced.amount].join(','))
          .join(';');
      } catch (e) {
        failures++;
        return `error:${(e as Error).message}`;
      }
    })
    .join('|');
}

describe('los datos que cargan hoy no cambian', () => {
  it(`${CASES} tarjetas al azar dan las mismas cifras que antes`, () => {
    const r = fixedRandom(424242n);
    const hash = createHash('sha256');
    let extras = 0;
    let lowers = 0;
    let adjusted = 0;
    for (let c = 0; c < CASES; c++) {
      const scenario = randomCardScenario(r);
      const card = scenario.card;
      let purchases = scenario.purchases;
      const payments: CardPayment[] = [];
      let on = new Date(Date.UTC(2026, 1, 1));
      for (let k = Number(r.next(6n)) + 1; k > 0; k--) {
        on = nextPaymentDay(r, on);
        if (r.next(5n) === 0n) {
          const target = r.pick(purchases.filter((p) => !p.isClosed));
          purchases = purchases.map((p) => (p.id === target.id ? p.adjust(randomAdjustment(r, card, on, payments.length)) : p));
          adjusted++;
          hash.update(`ajuste ${figures(card, purchases, payments, on)}\n`);
          continue;
        }
        const s = cardStatement(card, purchases, payments, on);
        const max = maxPayment(card, purchases, payments, on).amount;
        if (s.minimumPayment.amount > 0n && r.next(3n) === 0n) {
          const mode = payWithExtra(r, card, purchases, payments, on, s.minimumPayment.amount);
          if (mode) extras++;
          if (mode === 'LOWER') lowers++;
        } else if (max > 0n) payOn(card, purchases, payments, on, randomPaymentAmount(r, s.minimumPayment.amount, max));
        hash.update(`${c} ${figures(card, purchases, payments, on)}\n`);
      }
      hash.update(`fin ${figures(card, purchases, payments, addDaysUTC(on, 100))}\n`);
    }
    // Que los casos cubran lo que importa: plata de más en los dos modos y compras cuadradas.
    expect(extras).toBeGreaterThan(100);
    expect(lowers).toBeGreaterThan(50);
    expect(adjusted).toBeGreaterThan(100);
    // Todo carga hoy: ningún error en ninguna compra ningún día.
    expect(failures).toBe(0);
    console.info(`casos ${CASES}, abonos de más ${extras} (LOWER ${lowers}), ajustes ${adjusted}`);
    expect(hash.digest('hex')).toBe(DIGEST);
  }, 120_000);
});
