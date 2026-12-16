import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { BACKUP_VERSION, parseBackup } from './backup';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let now = new Date('2026-04-02T15:00:00Z');

beforeEach(async () => {
  now = new Date('2026-04-02T15:00:00Z');
  dbName = `bk7-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const prefix = 'La copia no se puede usar: ';
const BAD_PURCHASE = `${prefix}la compra «Nevera» tiene datos que no son válidos.`;
const cop = (n: string) => ({ amount: n, currency: 'COP' });

const acc = { id: 'a1', name: 'Banco', type: 'BANK', initialBalance: cop('5000000') };
const card = { id: 'c1', name: 'Visa', dueDay: 15, cutDay: 5, paymentAccountId: 'a1', fee: { kind: 'NONE' }, rate: { basis: 'MV', ppm: 20000 }, feeStartMonth: '2026-03', feesSettledThrough: null };
const adjustment = (over: Record<string, unknown> = {}) => ({
  madeOn: '2026-04-02',
  afterSeq: 0,
  dueDate: '2026-04-15',
  capital: cop('100000'),
  interest: cop('21300'),
  balance: cop('1000000'),
  remaining: 10,
  nextDueDate: '2026-05-15',
  dueDayAnchor: 15,
  ...over,
});
const purchase = (over: Record<string, unknown> = {}) => ({
  id: 'p1', cardId: 'c1', description: 'Nevera', category: 'Hogar', amount: cop('1200000'), installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15',
  monthlyRatePpm: 20000, paidInstallments: 0, closedOn: null, dueDayAnchor: 15, commission: null, adjustment: adjustment(),
  ...over,
});
const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 7,
    exportedAt: now.toISOString(),
    accounts: [acc],
    transactions: [],
    scheduledExpenses: [],
    scheduledIncomes: [],
    creditCards: [card],
    cardPurchases: [purchase()],
    cardPayments: [],
    ...over,
  });
const err = (text: string) => {
  const r = parseBackup(text);
  return r.ok ? 'OK' : r.error;
};

describe('copia v7: el ajuste con el extracto', () => {
  it('la versión actual (8) sigue leyendo esta forma', () => {
    expect(BACKUP_VERSION).toBe(8);
  });

  it('recupera el ajuste de la compra; ausente o null es una compra sin ajuste', () => {
    const r = parseBackup(file());
    if (!r.ok) throw new Error(r.error);
    const a = r.snapshot.cardPurchases[0]!.adjustment!;
    expect({ ...a, madeOn: a.madeOn.toISOString(), dueDate: a.dueDate.toISOString(), nextDueDate: a.nextDueDate.toISOString(), capital: a.capital.toJSON(), interest: a.interest.toJSON(), balance: a.balance.toJSON() }).toEqual({
      madeOn: '2026-04-02T00:00:00.000Z',
      afterSeq: 0,
      dueDate: '2026-04-15T00:00:00.000Z',
      capital: cop('100000'),
      interest: cop('21300'),
      balance: cop('1000000'),
      remaining: 10,
      nextDueDate: '2026-05-15T00:00:00.000Z',
      dueDayAnchor: 15,
    });
    for (const none of [null, undefined]) {
      const parsed = parseBackup(file({ cardPurchases: [purchase({ adjustment: none })] }));
      expect(parsed.ok && parsed.snapshot.cardPurchases[0]!.adjustment).toBeUndefined();
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ['capital negativo', { capital: cop('-1') }],
    ['saldo sin cuotas', { remaining: 0 }],
    ['más de 72 cuotas', { remaining: 73 }],
    ['cuotas que no son número', { remaining: '3' }],
    ['siguiente cuota antes del día límite', { nextDueDate: '2026-04-01' }],
    ['fecha dañada', { dueDate: '2026-13-40' }],
    ['fecha fuera de rango', { madeOn: '1999-12-31' }],
    ['otra moneda', { interest: { amount: '1', currency: 'USD' } }],
    ['nada que cobrar', { capital: cop('0'), interest: cop('0'), balance: cop('0'), remaining: 0 }],
    ['orden de pago negativo', { afterSeq: -1 }],
    ['día de pago imposible', { dueDayAnchor: 32 }],
    ['día de pago que no es número', { dueDayAnchor: '15' }],
  ])('un ajuste con %s no es válido', (_, over) => {
    expect(err(file({ cardPurchases: [purchase({ adjustment: adjustment(over) })] }))).toMatch(/^La copia (no se puede usar|de seguridad está dañada)/);
  });

  it('un ajuste sin día de pago se recupera con el de la compra', () => {
    const r = parseBackup(file({ cardPurchases: [purchase({ adjustment: adjustment({ dueDayAnchor: undefined }) })] }));
    expect(r.ok && r.snapshot.cardPurchases[0]!.adjustment!.dueDayAnchor).toBeUndefined();
  });

  it('un ajuste cuyo total (capital, intereses, saldo e interés estimado) no cabe en los números de la app no es válido', () => {
    const big = cop('4611686018427387904'); // 2^62: cada monto cabe, la suma no.
    expect(err(file({ cardPurchases: [purchase({ adjustment: adjustment({ capital: big, balance: big }) })] }))).toBe(BAD_PURCHASE);
  });

  it('un ajuste que no es un objeto no es válido', () => {
    expect(err(file({ cardPurchases: [purchase({ adjustment: 'sí' })] }))).toBe(BAD_PURCHASE);
  });

  it('un ajuste hecho con un pago que no está en la copia no es válido', () => {
    expect(err(file({ cardPurchases: [purchase({ adjustment: adjustment({ afterSeq: 1 }) })] }))).toBe(`${prefix}la compra «Nevera» se cuadró con un pago de la tarjeta que no está en la copia.`);
  });

  it('una compra liquidada con ajuste no es válida', () => {
    expect(err(file({ cardPurchases: [purchase({ closedOn: '2026-04-01' })] }))).toBe(BAD_PURCHASE);
  });

  it('un ajuste en una copia v6 o anterior no es válido; sin él se recupera', () => {
    for (const version of [3, 4, 5, 6]) {
      expect(err(file({ version }))).toBe(BAD_PURCHASE);
      expect(err(file({ version, cardPurchases: [purchase({ adjustment: undefined })] }))).toBe('OK');
    }
  });
});

describe('ida y vuelta con los servicios reales', () => {
  let accountId = '';
  let cardId = '';
  let purchaseId = '';
  beforeEach(async () => {
    await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '5000000' });
    accountId = (await s.accounts.list())[0]!.id;
    await s.cards.createCard({ name: 'Visa', dueDay: 15, cutDay: 5, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2' });
    cardId = (await s.cards.list())[0]!.id;
    await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15' });
    purchaseId = (await db.getAll('cardPurchases'))[0]!.id;
  });

  const stored = async (from: FinanzasDb) => ({ creditCards: await from.getAll('creditCards'), cardPurchases: await from.getAll('cardPurchases'), cardPayments: await from.getAll('cardPayments') });
  const seen = async (from: AppServices) => ({ cards: await from.cards.list(), debt: await from.cards.debtSummary(), projection: await from.summary.projection('2026-12-31') });

  it('una compra cuadrada y pagada después se recupera idéntica, y se le puede quitar el ajuste tras deshacer', async () => {
    expect(await s.cards.adjustPurchase(purchaseId, { capital: '100000', interest: '21300', balance: '1000000', remaining: 10, nextDueDate: '2026-05-15' })).toEqual({ ok: true });
    now = new Date('2026-04-10T15:00:00Z');
    expect(await s.cards.payCard(cardId, { paymentId: 'pago-1', amount: '121300', paidOn: '2026-04-10', fromAccountId: accountId })).toEqual({ ok: true });
    const { text, problem } = await s.backup.create();
    expect(problem).toBeNull();
    const saved = JSON.parse(text);
    expect(saved.version).toBe(7);
    expect(saved.cardPurchases[0].adjustment).toEqual(adjustment());

    const otherName = `bk7-otro-${Math.random()}`;
    const otherDb = await openFinanzasDb(otherName);
    try {
      const other = createServices({ db: otherDb, now: () => now, newId: () => `o-${++seq}` });
      const parsed = parseBackup(text);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(await other.backup.restore(parsed.snapshot)).toEqual({ ok: true });
      expect(await stored(otherDb)).toEqual(await stored(db));
      expect(await seen(other)).toEqual(await seen(s));
      expect((await other.backup.create()).text).toBe(text);
      expect(await other.cards.removeAdjustment(purchaseId)).toMatchObject({ ok: false });
      expect(await other.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
      expect(await other.cards.removeAdjustment(purchaseId)).toEqual({ ok: true });
    } finally {
      otherDb.close();
      await deleteDB(otherName);
    }
  });

  it('una compra sin ajuste no escribe el campo', async () => {
    const saved = JSON.parse((await s.backup.create()).text);
    expect('adjustment' in saved.cardPurchases[0]).toBe(false);
  });
});
