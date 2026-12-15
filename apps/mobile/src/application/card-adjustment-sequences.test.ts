import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdjustmentInput } from '@finanzas/ui';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let now = new Date('2026-07-05T15:00:00Z');
const day = () => now.toISOString().slice(0, 10);
const at = (d: string) => {
  now = new Date(`${d}T15:00:00Z`);
};
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** El 18 del mes siguiente a una fecha límite que cae un 18. */
const monthAfter = (dueDate: string) => {
  const [y, m] = dueDate.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 18)).toISOString().slice(0, 10);
};

async function open() {
  at('2026-07-05');
  dbName = `card-adjust-seq-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
}
async function close() {
  db.close();
  await deleteDB(dbName);
}

/** Tarjeta (2 % MV, pago el 18, corte el 28) con «Avance» de 1.200.000 a 12 y «Mercado» de 300.000 a 3. */
async function setup() {
  await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '50000000' });
  const accountId = (await s.accounts.list())[0]!.id;
  expect(await s.cards.createCard({ name: 'Visa', dueDay: 18, cutDay: 28, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2' })).toEqual({ ok: true });
  const cardId = (await s.cards.list())[0]!.id;
  for (const [description, amount, installments] of [['Avance', '1200000', 12], ['Mercado', '300000', 3]] as const) {
    expect(await s.cards.addPurchase({ cardId, description, amount, installments, purchaseDate: '2026-07-05', firstDueDate: '2026-08-18' })).toEqual({ ok: true });
  }
  const purchases = await db.getAll('cardPurchases');
  const idOf = (description: string) => purchases.find((p) => p.description === description)!.id;
  return { accountId, cardId, avance: idOf('Avance'), mercado: idOf('Mercado') };
}

async function payMinimum(cardId: string, accountId: string, paymentId: string, extra = 0n) {
  const shortcuts = await s.cards.paymentShortcuts(cardId, day());
  if (!shortcuts.ok) throw new Error(shortcuts.error);
  const wanted = BigInt(shortcuts.thisMonth) + extra;
  const amount = wanted < BigInt(shortcuts.max) ? wanted : BigInt(shortcuts.max);
  if (amount <= 0n) return { ok: true as const };
  return s.cards.payCard(cardId, { paymentId, amount: amount.toString(), paidOn: day(), fromAccountId: accountId });
}

beforeEach(open);
afterEach(close);

const STATEMENT: AdjustmentInput = { capital: '100000', interest: '21300', balance: '900000', remaining: 9, nextDueDate: '2026-10-18' };

describe('volver a cuadrar una compra que ya recibió pagos después de cuadrarla', () => {
  it('no se puede, dice qué deshacer, y la tarjeta sigue cargando aunque después se intente quitar el ajuste', async () => {
    const { accountId, cardId, avance } = await setup();
    at('2026-09-02');
    expect(await s.cards.adjustPurchase(avance, STATEMENT)).toEqual({ ok: true });
    at('2026-09-10');
    expect(await payMinimum(cardId, accountId, 'p1')).toEqual({ ok: true });

    const refused = { ok: false, error: expect.stringMatching(/^Después de cuadrarla, esta compra recibió pagos de la tarjeta \(el primero, el 10 sep\)\. Para volver a cuadrarla, primero deshaz esos pagos con «Deshacer último pago de la tarjeta»\.$/) };
    expect(await s.cards.adjustPurchase(avance, { ...STATEMENT, interest: '20000' })).toEqual(refused);
    expect(await s.cards.previewAdjustment(avance, { ...STATEMENT, interest: '20000' })).toEqual(refused);
    expect(await s.cards.removeAdjustment(avance)).toMatchObject({ ok: false });
    // La tarjeta lo dice antes de intentarlo.
    expect((await s.cards.list())[0]!.purchases.find((p) => p.id === avance)!.adjustmentLock).toBe(
      'Después de cuadrarla, esta compra recibió pagos de la tarjeta (el primero, el 10 sep). Para volver a cuadrarla o quitar el ajuste, primero deshaz esos pagos con «Deshacer último pago de la tarjeta».',
    );
    await expect(s.cards.list()).resolves.toHaveLength(1);
    await expect(s.summary.projection('2026-12-31')).resolves.toBeDefined();

    // Deshecho el pago, ya se puede volver a cuadrar.
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'p1' })).toEqual({ ok: true });
    expect(await s.cards.adjustPurchase(avance, { ...STATEMENT, interest: '20000' })).toEqual({ ok: true });
  });
});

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

const SEQUENCES = 500;
const STEPS = 7;

describe('propiedades: cuadrar, volver a cuadrar, pagar, deshacer y quitar en cualquier orden', () => {
  it(`en ${SEQUENCES} secuencias la tarjeta siempre carga, todo pago se guarda, cuadrar o quitar nunca crea ni cambia movimientos y deshacer un pago con plata de más devuelve las cifras de antes`, async () => {
    let lowering = 0;
    let undoneLowering = 0;
    let loweringAdjusted = 0;
    for (let n = 1; n <= SEQUENCES; n++) {
      if (n > 1) {
        await close();
        await open();
      }
      const random = rng(n);
      const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
      const amount = (max: number, step: number) => String(Math.floor(random() * (max / step + 1)) * step);
      const { accountId, cardId, avance, mercado } = await setup();
      const log: string[] = [];
      try {
        for (let step = 0; step < STEPS; step++) {
          at(addDays(day(), Math.floor(random() * 25)));
          const op = pick(['adjust', 'adjust', 'pay', 'pay', 'undo', 'remove'] as const);
          const purchase = pick([avance, mercado]);
          log.push(`${day()} ${op}${op === 'adjust' || op === 'remove' ? ` ${purchase === avance ? 'Avance' : 'Mercado'}` : ''}`);
          if (op === 'pay') {
            // Plata de más hasta 600.000: alcanza para el pago siguiente y para bajar cuotas (EXTRA), también en compras cuadradas.
            const before = { cards: await s.cards.list(), debt: await s.cards.debtSummary() };
            expect(await payMinimum(cardId, accountId, `p${step}`, random() < 0.5 ? BigInt(amount(600_000, 1_000)) : 0n)).toEqual({ ok: true });
            const last = (await db.getAll('cardPayments')).find((p) => p.id === `p${step}`);
            if (last?.allocations.some((a) => a.kind === 'EXTRA')) {
              lowering++;
              expect(last.extraMode).toBe('LOWER');
              const adjusted = new Set((await db.getAll('cardPurchases')).filter((p) => p.adjustment).map((p) => p.id));
              if (last.allocations.some((a) => a.kind === 'EXTRA' && adjusted.has(a.purchaseId))) loweringAdjusted++;
              // Deshacerlo a veces, enseguida: las cifras vuelven a ser exactamente las de antes.
              if (random() < 0.3) {
                expect(await s.cards.undoLastCardPayment(cardId, { paymentId: last.id })).toEqual({ ok: true });
                expect({ cards: await s.cards.list(), debt: await s.cards.debtSummary() }).toEqual(before);
                undoneLowering++;
              }
            }
          } else if (op === 'undo') {
            await s.cards.undoLastCardPayment(cardId);
          } else {
            const movements = await db.getAll('transactions');
            if (op === 'remove') await s.cards.removeAdjustment(purchase);
            else {
              const capital = amount(150_000, 1_000);
              const interest = amount(30_000, 100);
              const balance = amount(800_000, 10_000);
              const remaining = balance === '0' ? 0 : 1 + Math.floor(random() * 10);
              const view = (await s.cards.list())[0]!;
              await s.cards.adjustPurchase(purchase, { capital, interest, balance, remaining, nextDueDate: monthAfter(view.nextDueDate) });
            }
            expect(await db.getAll('transactions')).toEqual(movements);
          }
          await s.cards.list();
          await s.summary.projection(addDays(day(), 120));
        }
      } catch (e) {
        throw new Error(`Secuencia ${n} (${log.join(' → ')}): ${(e as Error).message}`);
      }
    }
    expect(lowering).toBeGreaterThan(100);
    expect(undoneLowering).toBeGreaterThan(20);
    expect(loweringAdjusted).toBeGreaterThan(20);
  }, 900_000);
});
