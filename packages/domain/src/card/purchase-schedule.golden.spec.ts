import { createHash } from 'node:crypto';
import { addDaysUTC } from '../shared/date';
import { cardCommitmentsWithPayments, cardDebtWithPayments, cardSnapshot } from './card-due';
import { changeDay, history, otherDay, randomCard } from './card-history.fixtures';
import type { CardPayment } from './card-payment';
import { fixedRandom } from './card-scenarios.fixtures';
import { cardStatement } from './card-statement';
import { firstBreakingPayment } from './cut-change';
import { purchaseSchedule } from './purchase-schedule';

/*
 * Huella de lo que calcula la app sobre 200 historias fijas: cuotas de cada compra, extracto, deuda y compromisos.
 * El valor esperado se sacó con el código publicado antes de separar una sola vez el reparto de cada pago por compra
 * (versión 19a0415): si un cambio de rendimiento altera una sola cifra, la huella cambia.
 */
const GOLDEN = '7478bd6af198464b18820532e513ec468e47f198060b7bf496cc1848e81440e4';

const plain = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));

it('las cuentas de 200 historias al azar dan lo mismo que el código publicado', () => {
  const r = fixedRandom(5_933_593n);
  const hash = createHash('sha256');
  for (let i = 0; i < 200; i++) {
    const { card: first, purchases: start } = randomCard(r);
    const payments: CardPayment[] = [];
    const { purchases, last } = history(r, first, start, payments, { handExtra: 0 });
    let card = first;
    const change = changeDay(r, card, last);
    const next = card.withCutDay(otherDay(r, card.dueDay, card.cutDay!), change);
    if (r.next(2n) === 0n && !firstBreakingPayment(next, purchases, payments, change)) card = next;
    for (const days of [0, 17, 45]) {
      const on = addDaysUTC(last, days);
      hash.update(plain(purchases.map((p) => purchaseSchedule(p, payments, card.cuts, on, card.dueDay))));
      hash.update(plain([cardSnapshot(card, purchases, payments, on).due, cardStatement(card, purchases, payments, on)]));
    }
    hash.update(plain([cardDebtWithPayments([card], purchases, payments), cardCommitmentsWithPayments([card], purchases, payments, last, addDaysUTC(last, 900))]));
  }
  expect(hash.digest('hex')).toBe(GOLDEN);
}, 60_000);
