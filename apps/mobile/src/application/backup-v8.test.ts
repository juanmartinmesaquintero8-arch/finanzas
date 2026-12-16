import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { BACKUP_VERSION, parseBackup } from './backup';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let now = new Date('2026-09-01T15:00:00Z');

const at = (day: string) => new Date(`${day}T15:00:00Z`);

beforeEach(async () => {
  now = at('2026-09-01');
  dbName = `bk8-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}`, cutChangeWithPayments: true });
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const BAD_CARD = 'La copia no se puede usar: la tarjeta «Visa» tiene datos que no son válidos.';
const cop = (n: string) => ({ amount: n, currency: 'COP' });

const acc = { id: 'a1', name: 'Banco', type: 'BANK', initialBalance: cop('5000000') };
const history = [{ until: '2026-12-15', cutDay: 1 }];
const card = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Visa',
  dueDay: 15,
  cutDay: 28,
  cutHistory: history,
  paymentAccountId: 'a1',
  fee: { kind: 'NONE' },
  rate: { basis: 'MV', ppm: 20000 },
  feeStartMonth: '2026-09',
  feesSettledThrough: null,
  ...over,
});
const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 8,
    exportedAt: now.toISOString(),
    accounts: [acc],
    transactions: [],
    scheduledExpenses: [],
    scheduledIncomes: [],
    creditCards: [card()],
    cardPurchases: [],
    cardPayments: [],
    ...over,
  });
const err = (text: string) => {
  const r = parseBackup(text);
  return r.ok ? 'OK' : r.error;
};

describe('copia v8: el historial del día de corte', () => {
  it('la versión es 8', () => {
    expect(BACKUP_VERSION).toBe(8);
  });

  it('recupera el historial; ausente o null es una tarjeta cuyo corte nunca cambió', () => {
    const r = parseBackup(file());
    if (!r.ok) throw new Error(r.error);
    expect(r.snapshot.creditCards[0]!.cutHistory).toEqual([{ until: new Date('2026-12-15T00:00:00Z'), cutDay: 1 }]);
    for (const none of [null, undefined]) {
      const parsed = parseBackup(file({ creditCards: [card({ cutHistory: none })] }));
      expect(parsed.ok && parsed.snapshot.creditCards[0]!.cutHistory).toEqual([]);
    }
  });

  it.each<[string, unknown]>([
    ['que no es una lista', { until: '2026-12-15', cutDay: 1 }],
    ['con un cambio que no es un objeto', ['2026-12-15']],
    ['con una fecha dañada', [{ until: '2026-13-40', cutDay: 1 }]],
    ['con una fecha fuera de rango', [{ until: '1999-12-31', cutDay: 1 }]],
    ['con fechas fuera de orden', [{ until: '2026-12-15', cutDay: 1 }, { until: '2026-11-15', cutDay: 5 }]],
    ['con dos cambios el mismo día', [{ until: '2026-12-15', cutDay: 1 }, { until: '2026-12-15', cutDay: 5 }]],
    ['con un día 0', [{ until: '2026-12-15', cutDay: 0 }]],
    ['con un día 32', [{ until: '2026-12-15', cutDay: 32 }]],
    ['con un día que no es número', [{ until: '2026-12-15', cutDay: '1' }]],
    ['con un corte igual al día de pago', [{ until: '2026-12-15', cutDay: 15 }]],
    ['con más de 24 cambios', Array.from({ length: 25 }, (_, i) => ({ until: `20${24 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-10`, cutDay: 1 + (i % 2) }))],
  ])('un historial %s no es válido', (_, cutHistory) => {
    expect(err(file({ creditCards: [card({ cutHistory })] }))).toMatch(/^La copia no se puede usar: la tarjeta «Visa» tiene/);
  });

  it('un historial sin día de corte no es válido', () => {
    expect(err(file({ creditCards: [card({ cutDay: null })] }))).toBe(BAD_CARD);
  });

  it('un historial en una copia v7 o anterior no es válido; sin él se recupera', () => {
    for (const version of [3, 4, 5, 6, 7]) {
      expect(err(file({ version }))).toBe(BAD_CARD);
      expect(err(file({ version, creditCards: [card({ cutHistory: undefined })] }))).toBe('OK');
    }
  });
});

describe('ida y vuelta con los servicios reales', () => {
  it('una tarjeta con el corte cambiado y pagos se recupera idéntica, con lo ya cortado intacto', async () => {
    await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '5000000' });
    const accountId = (await s.accounts.list())[0]!.id;
    const input = { name: 'Visa', dueDay: 15, cutDay: 1, paymentAccountId: accountId, feeKind: 'FIXED_MONTHLY' as const, feeAmount: '18000', rateBasis: 'MV' as const, rateText: '2' };
    await s.cards.createCard(input);
    const cardId = (await s.cards.list())[0]!.id;
    await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-09-02', firstDueDate: '2026-10-15' });
    now = at('2026-10-15');
    const minimum = (await s.cards.list())[0]!.statement!.minimumPayment;
    expect(await s.cards.payCard(cardId, { paymentId: 'pago-1', amount: minimum, paidOn: '2026-10-15', fromAccountId: accountId })).toEqual({ ok: true });
    now = at('2026-10-20');
    expect(await s.cards.updateCard(cardId, { ...input, cutDay: 28 })).toEqual({ ok: true });

    const { text, problem } = await s.backup.create();
    expect(problem).toBeNull();
    const saved = JSON.parse(text);
    expect(saved.version).toBe(8);
    expect(saved.creditCards[0].cutHistory).toEqual([{ until: '2026-10-19', cutDay: 1 }]);

    const otherName = `bk8-otro-${Math.random()}`;
    const otherDb = await openFinanzasDb(otherName);
    try {
      const other = createServices({ db: otherDb, now: () => now, newId: () => `o-${++seq}`, cutChangeWithPayments: false });
      const parsed = parseBackup(text);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(await other.backup.restore(parsed.snapshot)).toEqual({ ok: true });
      expect(await otherDb.getAll('creditCards')).toEqual(await db.getAll('creditCards'));
      expect(await other.cards.list()).toEqual(await s.cards.list());
      expect(await other.summary.projection('2027-06-30')).toEqual(await s.summary.projection('2027-06-30'));
      expect((await other.backup.create()).text).toBe(text);
    } finally {
      otherDb.close();
      await deleteDB(otherName);
    }
  });

  it('una tarjeta cuyo corte nunca cambió no escribe el campo', async () => {
    await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '5000000' });
    const accountId = (await s.accounts.list())[0]!.id;
    await s.cards.createCard({ name: 'Visa', dueDay: 15, cutDay: 1, paymentAccountId: accountId, feeKind: 'NONE' });
    const saved = JSON.parse((await s.backup.create()).text);
    expect('cutHistory' in saved.creditCards[0]).toBe(false);
  });

  it('sin historial en ninguna tarjeta la copia sale como v7 (la versión publicada la puede restaurar); con historial, v8', async () => {
    await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '5000000' });
    const accountId = (await s.accounts.list())[0]!.id;
    const input = { name: 'Visa', dueDay: 15, cutDay: 1, paymentAccountId: accountId, feeKind: 'NONE' as const };
    await s.cards.createCard(input);
    const cardId = (await s.cards.list())[0]!.id;
    const plain = (await s.backup.create()).text;
    expect(JSON.parse(plain).version).toBe(7);
    expect(parseBackup(plain).ok).toBe(true);

    await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-09-02', firstDueDate: '2026-10-15' });
    now = at('2026-10-15');
    const minimum = (await s.cards.list())[0]!.statement!.minimumPayment;
    expect(await s.cards.payCard(cardId, { paymentId: 'pago-1', amount: minimum, paidOn: '2026-10-15', fromAccountId: accountId })).toEqual({ ok: true });
    now = at('2026-10-20');
    expect(await s.cards.updateCard(cardId, { ...input, cutDay: 28 })).toEqual({ ok: true });
    const withHistory = (await s.backup.create()).text;
    expect(JSON.parse(withHistory).version).toBe(8);
    expect(parseBackup(withHistory).ok).toBe(true);
  });
});
