import { deleteDB } from 'idb';
import { expect, it } from 'vitest';
import { openFinanzasDb } from '@/data/database';
import { createServices } from './create-services';

/** Generador con semilla: cada secuencia se puede repetir. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const daysFrom = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY_MS;
const nextMonth18 = (day: string) => {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 18)).toISOString().slice(0, 10);
};
const SEQUENCES = 120;
const STEPS = 9;

it(`en ${SEQUENCES} historias al azar, el aviso de Inicio dice lo mismo que la pantalla de la tarjeta`, async () => {
  const seen = { soon: 0, overdue: 0, none: 0, adjusted: 0, cutChanged: 0 };
  for (let n = 1; n <= SEQUENCES; n++) {
    const random = rng(n);
    const upTo = (max: number, step = 1) => Math.floor(random() * (max / step + 1)) * step;
    const name = `alerts-random-${n}-${Math.random()}`;
    const db = await openFinanzasDb(name);
    let today = '2026-07-05';
    let seq = 0;
    const s = createServices({ db, now: () => new Date(`${today}T15:00:00Z`), newId: () => `id-${++seq}`, cutChangeWithPayments: true });
    const log: string[] = [];
    try {
      await s.accounts.create({ name: 'Banco Uno', type: 'BANK', initialBalance: '90000000' });
      const accountId = (await s.accounts.list())[0]!.id;
      const terms = { name: 'Azul', dueDay: 18, paymentAccountId: accountId, rateBasis: 'MV' as const, rateText: '2', ...(random() < 0.5 ? { feeKind: 'FIXED_MONTHLY' as const, feeAmount: '18000' } : { feeKind: 'NONE' as const }) };
      expect(await s.cards.createCard({ ...terms, cutDay: 28 })).toEqual({ ok: true });
      const view = async () => (await s.cards.list())[0]!;
      const cardId = (await view()).id;
      for (const [description, amount, installments, commission] of [['Silla', '1200000', 12, '6000'], ['Libros', '300000', 3, '0']] as const) {
        expect(await s.cards.addPurchase({ cardId, description, amount, installments, commission, purchaseDate: today, firstDueDate: '2026-08-18' })).toEqual({ ok: true });
      }

      for (let step = 0; step < STEPS; step++) {
        today = addDays(today, upTo(24));
        const card = await view();
        const op = ['pay', 'pay', 'extra', 'partial', 'undo', 'adjust', 'cut', 'wait'][upTo(7)]!;
        log.push(`${today} ${op}`);
        if (op === 'pay' || op === 'extra' || op === 'partial') {
          const minimum = BigInt(card.statement?.minimumPayment ?? '0');
          const max = BigInt(card.statement?.totalPayment ?? '0');
          const wanted = op === 'pay' ? minimum : op === 'extra' ? minimum + BigInt(upTo(400_000, 1_000)) : minimum / 2n;
          const amount = wanted < max ? wanted : max;
          if (amount > 0n) expect(await s.cards.payCard(cardId, { paymentId: `p${step}`, amount: amount.toString(), paidOn: today, fromAccountId: accountId })).toEqual({ ok: true });
        } else if (op === 'undo') {
          await s.cards.undoLastCardPayment(cardId);
        } else if (op === 'adjust') {
          await s.cards.adjustPurchase(card.purchases[upTo(1)]!.id, { capital: String(upTo(150_000, 1_000)), interest: String(upTo(30_000, 100)), balance: String(10_000 + upTo(500_000, 10_000)), remaining: 1 + upTo(8), nextDueDate: nextMonth18(card.nextDueDate) });
        } else if (op === 'cut') {
          await s.cards.updateCard(cardId, { ...terms, cutDay: [25, 28, 30, 5][upTo(3)]! });
        }

        // Lo que se ve en la tarjeta, comparado con lo que avisa Inicio, ese día y cerca de la fecha de pago.
        for (const day of [today, addDays(today, upTo(12))]) {
          today = day;
          const shown = await view();
          const { alerts, unchecked } = await s.summary.paymentAlerts();
          expect(unchecked).toEqual([]);
          const minimum = shown.statement?.minimumPayment ?? '0';
          const overdue = shown.overdue !== '0';
          const left = daysFrom(today, shown.nextDueDate);
          if (minimum === '0' || (!overdue && left > 5)) {
            expect(alerts).toEqual([]);
            seen.none++;
            continue;
          }
          expect(alerts).toHaveLength(1);
          expect(alerts[0]).toMatchObject({ cardId, minimumPayment: minimum, overdue });
          if (overdue) {
            expect(alerts[0]!.dueDate < today).toBe(true);
            seen.overdue++;
          } else {
            expect(alerts[0]).toMatchObject({ dueDate: shown.nextDueDate, daysLeft: left });
            seen.soon++;
          }
          if (shown.purchases.some((p) => p.adjustedOn)) seen.adjusted++;
          if (shown.cutHistory) seen.cutChanged++;
        }
      }
    } catch (e) {
      throw new Error(`Historia ${n} (${log.join(' → ')}): ${(e as Error).message}`);
    } finally {
      db.close();
      await deleteDB(name);
    }
  }
  // Que el azar sí haya pasado por cada caso.
  for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(20);
}, 300_000);
