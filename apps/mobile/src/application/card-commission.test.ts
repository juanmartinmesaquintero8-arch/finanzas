import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let accountId = '';
let cardId = '';
const now = new Date('2026-11-03T15:00:00Z');

const LOCKED = 'Esta compra ya tiene cuotas pagadas: solo puedes cambiar la descripción y la categoría.';
const OWED = 'Esta compra tiene comisión pendiente: págala con «Pagar tarjeta».';

beforeEach(async () => {
  dbName = `card-commission-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
  await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '10000000' });
  accountId = (await s.accounts.list())[0]!.id;
  expect(await s.cards.createCard({ name: 'Credito nu', dueDay: 18, cutDay: 28, paymentAccountId: accountId, feeKind: 'NONE' })).toEqual({ ok: true });
  cardId = (await s.cards.list())[0]!.id;
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const advance = (over: Record<string, unknown> = {}) => ({
  cardId,
  description: 'Avance a cuenta',
  amount: '1000000',
  installments: 8,
  purchaseDate: '2026-11-03',
  firstDueDate: '2026-12-18',
  commission: '5000',
  ...over,
});
const stored = async () => (await db.getAll('cardPurchases'))[0]!;
const commissionCommitments = async () => (await s.summary.projection('2026-12-31')).commitments.filter((c) => c.description.endsWith('(comisión)'));

describe('compras con comisión', () => {
  it('agrega un avance con comisión 5.000; Saldo Real lo resta el 18 dic', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect((await stored()).commission).toBe('5000');
    const proj = await s.summary.projection('2026-12-31');
    expect(proj.commitments.find((c) => c.description === 'Avance a cuenta (comisión)')).toMatchObject({ date: '2026-12-18', amount: { amount: '5000' } });
  });

  it('comisión mayor que el monto: error en palabras simples y nada guardado', async () => {
    const result = await s.cards.addPurchase(advance({ amount: '100000', commission: '100001' }));
    expect(result).toEqual({ ok: false, error: 'La comisión no puede ser mayor que el monto de la compra' });
    expect(await db.getAll('cardPurchases')).toHaveLength(0);
  });

  it('sin comisión, la compra se guarda y se edita igual que siempre', async () => {
    expect(await s.cards.addPurchase(advance({ commission: undefined }))).toEqual({ ok: true });
    expect((await stored()).commission ?? '0').toBe('0');
    expect(await commissionCommitments()).toHaveLength(0);
    const id = (await stored()).id;
    expect(await s.cards.updatePurchase(id, advance({ commission: undefined, description: 'Otro nombre', amount: '900000' }))).toEqual({ ok: true });
    expect(await stored()).toMatchObject({ description: 'Otro nombre', amount: '900000' });
    expect((await stored()).commission ?? '0').toBe('0');
  });

  it('REVIEW 4: con 2 cuotas ya pagadas, la comisión no se debe ni crea movimientos', async () => {
    expect(await s.cards.addPurchase(advance({ paidInstallments: 2 }))).toEqual({ ok: true });
    expect(await s.cards.paymentShortcuts(cardId, '2026-11-03')).toMatchObject({ ok: true, max: '750000' });
    expect(await commissionCommitments()).toHaveLength(0);
    expect(await db.getAll('transactions')).toHaveLength(0);
  });
});

describe('editar una compra con comisión', () => {
  async function seeded() {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    return (await stored()).id;
  }
  /** Un pago de tarjeta que ya reparte plata a la comisión de la compra. */
  async function seedPayment(purchaseId: string) {
    await db.put('cardPayments', {
      id: 'pago-1',
      cardId,
      seq: 1,
      paidOn: '2026-11-03T00:00:00.000Z',
      fromAccountId: accountId,
      total: '1000',
      currency: 'COP',
      extraMode: null,
      allocations: [{ kind: 'COMMISSION', purchaseId, amount: '1000' }],
      transactionIds: [],
    });
  }

  it('sin pagos, cambiar la descripción sin enviar la comisión la conserva', async () => {
    const id = await seeded();
    expect(await s.cards.updatePurchase(id, advance({ commission: undefined, description: 'Avance nuevo' }))).toEqual({ ok: true });
    expect(await stored()).toMatchObject({ description: 'Avance nuevo', commission: '5000' });
  });

  it("sin pagos, enviar '0' quita la comisión", async () => {
    const id = await seeded();
    expect(await s.cards.updatePurchase(id, advance({ commission: '0' }))).toEqual({ ok: true });
    expect((await stored()).commission ?? '0').toBe('0');
    expect(await commissionCommitments()).toHaveLength(0);
  });

  it('sin pagos, enviar otra comisión la cambia', async () => {
    const id = await seeded();
    expect(await s.cards.updatePurchase(id, advance({ commission: '7000' }))).toEqual({ ok: true });
    expect((await stored()).commission).toBe('7000');
  });

  it('con pagos, cambiar solo la descripción se permite y conserva la comisión (sin enviarla)', async () => {
    const id = await seeded();
    await seedPayment(id);
    expect(await s.cards.updatePurchase(id, advance({ commission: undefined, description: 'Solo texto' }))).toEqual({ ok: true });
    expect(await stored()).toMatchObject({ description: 'Solo texto', commission: '5000' });
  });

  it('con pagos, enviar la misma comisión también se permite y la conserva', async () => {
    const id = await seeded();
    await seedPayment(id);
    expect(await s.cards.updatePurchase(id, advance({ commission: '5000', description: 'Solo texto' }))).toEqual({ ok: true });
    expect(await stored()).toMatchObject({ description: 'Solo texto', commission: '5000' });
  });

  it('con pagos, enviar otra comisión se rechaza y no escribe nada', async () => {
    const id = await seeded();
    await seedPayment(id);
    const before = await db.getAll('cardPurchases');
    expect(await s.cards.updatePurchase(id, advance({ commission: '6000', description: 'No debe guardarse' }))).toEqual({ ok: false, error: LOCKED });
    expect(await db.getAll('cardPurchases')).toEqual(before);
  });

  it("con pagos, enviar '0' (quitarla) también se rechaza", async () => {
    const id = await seeded();
    await seedPayment(id);
    expect(await s.cards.updatePurchase(id, advance({ commission: '0' }))).toEqual({ ok: false, error: LOCKED });
    expect((await stored()).commission).toBe('5000');
  });

  it('con cuotas pagadas del sistema anterior, cambiar la comisión se rechaza', async () => {
    expect(await s.cards.addPurchase(advance({ commission: undefined, paidInstallments: 1 }))).toEqual({ ok: true });
    const id = (await stored()).id;
    expect(await s.cards.updatePurchase(id, advance({ commission: '5000', paidInstallments: 1 }))).toEqual({ ok: false, error: LOCKED });
  });
});

describe('sistema anterior de pago', () => {
  it('pagar cuota y liquidar se rechazan si la compra debe comisión', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    const id = (await stored()).id;
    const before = await db.getAll('transactions');
    expect(await s.cards.payInstallment(id, { fromAccountId: accountId, paidOn: '2026-12-18' })).toEqual({ ok: false, error: OWED });
    expect(await s.cards.settle(id, { fromAccountId: accountId, paidOn: '2026-12-18' })).toEqual({ ok: false, error: OWED });
    expect(await db.getAll('transactions')).toEqual(before);
    expect((await stored()).paidInstallments).toBe(0);
  });

  it('sin comisión, pagar cuota sigue funcionando', async () => {
    expect(await s.cards.addPurchase(advance({ commission: undefined }))).toEqual({ ok: true });
    const id = (await stored()).id;
    expect(await s.cards.payInstallment(id, { fromAccountId: accountId, paidOn: '2026-12-18' })).toEqual({ ok: true });
  });
});
