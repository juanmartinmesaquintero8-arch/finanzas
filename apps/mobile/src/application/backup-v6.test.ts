import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { BACKUP_VERSION, parseBackup } from './backup';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let now = new Date('2026-03-10T15:00:00Z');

beforeEach(async () => {
  now = new Date('2026-03-10T15:00:00Z');
  dbName = `bk6-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const prefix = 'La copia no se puede usar: ';
const who = `${prefix}un pago de la tarjeta «Visa»`;
const BAD_PAYMENT = `${who} tiene datos que no son válidos.`;
const BAD_PURCHASE = `${prefix}la compra «Nevera» tiene datos que no son válidos.`;
const cop = (n: string) => ({ amount: n, currency: 'COP' });

const acc = { id: 'a1', name: 'Banco', type: 'BANK', initialBalance: cop('5000000') };
const card = { id: 'c1', name: 'Visa', dueDay: 15, cutDay: null, paymentAccountId: 'a1', fee: { kind: 'NONE' }, rate: { basis: 'MV', ppm: 20000 }, feeStartMonth: '2026-03', feesSettledThrough: null };
const purchase = (over: Record<string, unknown> = {}) => ({
  id: 'p1', cardId: 'c1', description: 'Nevera', category: 'Hogar', amount: cop('1200000'), installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15',
  monthlyRatePpm: 20000, paidInstallments: 0, closedOn: null, dueDayAnchor: 15, commission: cop('5000'),
  ...over,
});
const tx = (id: string, amount: string) => ({ id, type: 'EXPENSE', amount: cop(amount), date: '2026-04-15T00:00:00.000Z', description: 'Pago', category: null, accountId: 'a1' });
const commission = (amount: string, purchaseId = 'p1') => ({ kind: 'COMMISSION', purchaseId, amount: cop(amount) });
const installment = { kind: 'INSTALLMENT', purchaseId: 'p1', number: 1, interest: cop('24000'), capital: cop('26000') };
const payment = (over: Record<string, unknown> = {}) => ({
  id: 'pago-1', cardId: 'c1', seq: 1, paidOn: '2026-04-15', fromAccountId: 'a1', total: cop('55000'), extraMode: null,
  allocations: [commission('5000'), installment],
  transactionIds: ['pt-pago-1-01', 'pt-pago-1-02', 'pt-pago-1-03'],
  ...over,
});
/** Un pago que solo lleva comisión, sin movimientos. */
const onlyCommission = (id: string, order: number, amount: string) => payment({ id, seq: order, total: cop(amount), allocations: [commission(amount)], transactionIds: [] });
const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 6,
    exportedAt: now.toISOString(),
    accounts: [acc],
    transactions: [tx('pt-pago-1-01', '26000'), tx('pt-pago-1-02', '24000'), tx('pt-pago-1-03', '5000')],
    scheduledExpenses: [],
    scheduledIncomes: [],
    creditCards: [card],
    cardPurchases: [purchase()],
    cardPayments: [payment()],
    ...over,
  });
const err = (text: string) => {
  const r = parseBackup(text);
  return r.ok ? 'OK' : r.error;
};
const snapshotOf = (text: string) => {
  const r = parseBackup(text);
  if (!r.ok) throw new Error(r.error);
  return r.snapshot;
};

describe('copia v6: lo que trae el archivo', () => {
  it('la versión actual (7) sigue leyendo esta forma', () => {
    expect(BACKUP_VERSION).toBe(7);
  });

  it('recupera la comisión de la compra y la parte COMMISSION del pago', () => {
    const { cardPurchases, cardPayments } = snapshotOf(file());
    expect(cardPurchases[0]!.commission.toJSON()).toEqual(cop('5000'));
    const [part] = cardPayments[0]!.allocations;
    if (part?.kind !== 'COMMISSION') throw new Error('La primera parte debía ser la comisión.');
    expect(part.purchaseId).toBe('p1');
    expect(part.amount.toJSON()).toEqual(cop('5000'));
  });

  it('comisión ausente, null o 0 vale 0', () => {
    const { commission: _omitted, ...without } = purchase();
    for (const p of [without, purchase({ commission: null }), purchase({ commission: cop('0') })]) {
      expect(snapshotOf(file({ cardPurchases: [p], cardPayments: [] })).cardPurchases[0]!.commission.amount).toBe(0n);
    }
  });

  it('una comisión que no puede ser: mayor que el monto, negativa, en otra moneda o dañada', () => {
    const bad = (value: unknown) => err(file({ cardPurchases: [purchase({ commission: value })], cardPayments: [] }));
    expect(bad(cop('1200000'))).toBe('OK');
    expect(bad(cop('1200001'))).toBe(BAD_PURCHASE);
    expect(bad(cop('-1'))).toBe(BAD_PURCHASE);
    expect(bad({ amount: '5000', currency: 'USD' })).toBe(BAD_PURCHASE);
    expect(bad(cop('99999999999999999999'))).toBe(`${prefix}la compra «Nevera» tiene un monto demasiado grande.`);
    expect(bad(5000)).toBe('La copia de seguridad está dañada o incompleta, así que no se puede usar.');
  });

  it('el reparto con comisión tiene que sumar el total', () => {
    expect(err(file({ cardPayments: [payment({ total: cop('50000') })] }))).toBe(`${who} tiene un reparto que no suma el total.`);
  });

  it('una parte COMMISSION en cero o sin compra no es válida', () => {
    expect(err(file({ cardPayments: [payment({ total: cop('50000'), allocations: [commission('0'), installment] })] }))).toBe(BAD_PAYMENT);
    expect(err(file({ cardPayments: [payment({ allocations: [{ kind: 'COMMISSION', amount: cop('5000') }, installment] })] }))).toBe(`${who} tiene un identificador que no es válido.`);
  });

  it('una parte COMMISSION negativa, aunque la suma cuadre, o en otra moneda no es válida', () => {
    expect(err(file({ cardPayments: [payment({ total: cop('49000'), allocations: [commission('-1000'), installment] })] }))).toBe(BAD_PAYMENT);
    expect(err(file({ cardPayments: [payment({ allocations: [{ ...commission('5000'), amount: { amount: '5000', currency: 'USD' } }, installment] })] }))).toBe(BAD_PAYMENT);
  });
});

describe('copia v6: la comisión pagada cuadra con la compra', () => {
  it('no se puede pagar más comisión de la que tiene la compra, en un pago o sumando varios', () => {
    expect(err(file({ cardPayments: [payment({ total: cop('56000'), allocations: [commission('6000'), installment] })] }))).toBe(BAD_PAYMENT);
    expect(err(file({ cardPayments: [onlyCommission('x1', 1, '3000'), onlyCommission('x2', 2, '2000')] }))).toBe('OK');
    expect(err(file({ cardPayments: [onlyCommission('x1', 1, '3000'), onlyCommission('x2', 2, '2001')] }))).toBe(BAD_PAYMENT);
  });

  it('a una compra sin comisión, o registrada con cuotas ya pagadas, no se le puede pagar comisión', () => {
    expect(err(file({ cardPurchases: [purchase({ commission: null })], cardPayments: [onlyCommission('x1', 1, '1')] }))).toBe(BAD_PAYMENT);
    expect(err(file({ cardPurchases: [purchase({ paidInstallments: 1 })], cardPayments: [onlyCommission('x1', 1, '5000')] }))).toBe(BAD_PAYMENT);
  });

  it('una comisión pagada a una compra cerrada no es válida', () => {
    expect(err(file({ cardPurchases: [purchase({ closedOn: '2026-04-20' })], cardPayments: [onlyCommission('x1', 1, '5000')] }))).toBe(BAD_PAYMENT);
  });

  it('una comisión pagada a una compra de otra tarjeta no es válida', () => {
    const other = { ...card, id: 'c2', name: 'Master' };
    expect(err(file({ creditCards: [card, other], cardPurchases: [purchase({ cardId: 'c2' })], cardPayments: [onlyCommission('x1', 1, '5000')] }))).toBe(`${who} reparte plata a una compra de otra tarjeta.`);
  });
});

describe('las copias v5 o anteriores no conocen la comisión', () => {
  const noCommission = { cardPurchases: [purchase({ commission: null })], cardPayments: [payment({ total: cop('50000'), allocations: [installment] })] };

  it('una parte COMMISSION en una copia v5 no es válida', () => {
    expect(err(file({ version: 5, cardPurchases: [purchase({ commission: null })] }))).toBe(BAD_PAYMENT);
  });

  it('una compra con comisión en una copia v3, v4 o v5 no es válida; con null se recupera', () => {
    for (const version of [3, 4, 5]) {
      expect(err(file({ version, cardPayments: [] }))).toBe(BAD_PURCHASE);
      expect(err(file({ version, ...noCommission }))).toBe('OK');
    }
  });
});

describe('ida y vuelta con los servicios reales', () => {
  let accountId = '';
  let cardId = '';
  beforeEach(async () => {
    await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '5000000' });
    accountId = (await s.accounts.list())[0]!.id;
    await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2' });
    cardId = (await s.cards.list())[0]!.id;
  });

  const add = async (over: Record<string, unknown> = {}) => {
    const description = (over.description as string | undefined) ?? 'Avance';
    expect(
      await s.cards.addPurchase({ cardId, description, amount: '1200000', commission: '5000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar', ...over }),
    ).toEqual({ ok: true });
    return (await db.getAll('cardPurchases')).find((p) => p.description === description)!.id;
  };
  const payOnApril15 = async (paymentId: string, amount: string) => {
    now = new Date('2026-04-15T15:00:00Z');
    expect(await s.cards.payCard(cardId, { paymentId, amount, paidOn: '2026-04-15', fromAccountId: accountId })).toEqual({ ok: true });
  };
  const stored = async (from: FinanzasDb) => ({
    accounts: await from.getAll('accounts'),
    transactions: await from.getAll('transactions'),
    creditCards: await from.getAll('creditCards'),
    cardPurchases: await from.getAll('cardPurchases'),
    cardPayments: await from.getAll('cardPayments'),
  });
  /** Lo que la persona ve de sus tarjetas y su plata. */
  const seen = async (from: AppServices) => ({
    cards: await from.cards.list(),
    debt: await from.cards.debtSummary(),
    shortcuts: await from.cards.paymentShortcuts(cardId, '2026-04-15'),
    projection: await from.summary.projection('2026-12-31'),
  });

  /** Exporta, importa en un almacén vacío y comprueba que todo quedó idéntico; luego sigue con lo recuperado. */
  async function roundTrip(then?: (other: AppServices, otherDb: FinanzasDb) => Promise<void>): Promise<string> {
    const { text, problem } = await s.backup.create();
    expect(problem).toBeNull();
    const otherName = `bk6-otro-${Math.random()}`;
    const otherDb = await openFinanzasDb(otherName);
    try {
      const other = createServices({ db: otherDb, now: () => now, newId: () => `o-${++seq}` });
      expect(await other.backup.restore(snapshotOf(text))).toEqual({ ok: true });
      expect(await stored(otherDb)).toEqual(await stored(db));
      expect(await seen(other)).toEqual(await seen(s));
      expect((await other.backup.create()).text).toBe(text);
      await then?.(other, otherDb);
    } finally {
      otherDb.close();
      await deleteDB(otherName);
    }
    return text;
  }
  /** Deshacer el último pago hace lo mismo en el almacén original y en el recuperado. */
  const undoBoth = async (other: AppServices, otherDb: FinanzasDb) => {
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await other.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await stored(otherDb)).toEqual(await stored(db));
    expect(await seen(other)).toEqual(await seen(s));
  };

  it('un avance con la comisión pagada en dos partes y la cuota a medias', async () => {
    await add();
    await payOnApril15('pago-1', '3000');
    await payOnApril15('pago-2', '52000');
    expect((await db.getAll('cardPayments')).map((p) => p.allocations.map((a) => a.kind))).toEqual([['COMMISSION'], ['COMMISSION', 'INSTALLMENT']]);
    const text = await roundTrip(async (other, otherDb) => {
      await undoBoth(other, otherDb);
      expect(await db.count('cardPayments')).toBe(1);
      expect((await db.getAllKeys('transactions'))).toEqual(['pt-pago-1-01']);
    });
    const saved = JSON.parse(text);
    expect(saved.version).toBe(7);
    expect(Object.keys(saved.cardPurchases[0]).at(-1)).toBe('commission');
    expect(saved.cardPurchases[0].commission).toEqual(cop('5000'));
    expect(saved.cardPayments[0].allocations).toEqual([{ kind: 'COMMISSION', purchaseId: saved.cardPurchases[0].id, amount: cop('3000') }]);
  });

  it('una compra sin comisión se escribe con null', async () => {
    await add({ commission: undefined });
    expect(JSON.parse(await roundTrip()).cardPurchases[0].commission).toBeNull();
  });

  it('una compra registrada con cuotas ya pagadas conserva su comisión, que se da por pagada', async () => {
    await add({ paidInstallments: 1 });
    await payOnApril15('pago-1', '50000');
    expect((await db.getAll('cardPayments'))[0]!.allocations.map((a) => a.kind)).not.toContain('COMMISSION');
    const saved = JSON.parse(await roundTrip(undoBoth));
    expect(saved.cardPurchases[0]).toMatchObject({ paidInstallments: 1, commission: cop('5000') });
  });

  it('si se elimina un avance después de pagar su comisión, el pago y sus movimientos se recuperan idénticos', async () => {
    const id = await add();
    await payOnApril15('pago-1', '55000');
    expect(await s.cards.removePurchase(id)).toEqual({ ok: true });
    const before = await stored(db);
    expect(before.cardPurchases).toEqual([]);
    expect(before.cardPayments[0]!.allocations[0]).toEqual({ kind: 'COMMISSION', purchaseId: id, amount: '5000' });
    expect(before.transactions.map((t) => t.amount)).toEqual(['26000', '24000', '5000']);
    await roundTrip(async (other, otherDb) => {
      await undoBoth(other, otherDb);
      expect(await otherDb.count('cardPayments')).toBe(0);
      expect(await otherDb.count('transactions')).toBe(0);
    });
  });

  it('la app no puede dejar una comisión pagada en una compra cerrada', async () => {
    const id = await add();
    const close = { paidOn: '2026-04-15', fromAccountId: accountId };
    const owes = { ok: false, error: 'Esta compra tiene comisión pendiente: págala con «Pagar tarjeta».' };
    now = new Date('2026-04-15T15:00:00Z');
    // Con la comisión pendiente no se puede liquidar.
    expect(await s.cards.settle(id, close)).toEqual(owes);
    // Con la comisión pagada (en parte o con todo lo demás) tampoco, y pagarlo todo no la cierra.
    await payOnApril15('pago-1', '3000');
    expect((await s.cards.settle(id, close)).ok).toBe(false);
    const shortcuts = await s.cards.paymentShortcuts(cardId, '2026-04-15');
    if (!shortcuts.ok) throw new Error(shortcuts.error);
    await payOnApril15('pago-2', shortcuts.max);
    expect((await s.cards.settle(id, close)).ok).toBe(false);
    expect((await db.get('cardPurchases', id))!.closedOn ?? null).toBeNull();
    await roundTrip();
    // Al deshacer los pagos la comisión vuelve a deberse, así que sigue sin poderse liquidar.
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await s.cards.settle(id, close)).toEqual(owes);
  });

  it('una compra con comisión dada por pagada sí se liquida, y los pagos que siguen no le reparten nada', async () => {
    const id = await add({ paidInstallments: 1 });
    now = new Date('2026-04-15T15:00:00Z');
    expect(await s.cards.settle(id, { paidOn: '2026-04-15', fromAccountId: accountId })).toEqual({ ok: true });
    const otherId = await add({ description: 'Otro avance' });
    await payOnApril15('pago-1', '55000');
    const [paid] = await db.getAll('cardPayments');
    expect(paid!.allocations.map((a) => (a.kind === 'FEE' ? a.month : a.purchaseId))).toEqual([otherId, otherId]);
    await roundTrip(undoBoth);
  });
});
