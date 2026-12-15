import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdjustmentInput } from '@finanzas/ui';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let accountId = '';
let now = new Date('2026-07-05T15:00:00Z');

const at = (day: string) => {
  now = new Date(`${day}T15:00:00Z`);
};

/** Lo que dice el extracto inventado del 18 de septiembre para el avance. */
const STATEMENT: AdjustmentInput = { capital: '100000', interest: '21300', balance: '1000000', remaining: 10, nextDueDate: '2026-10-18' };
const REMOVE_FIRST = /quita el ajuste/i;

beforeEach(async () => {
  at('2026-07-05');
  dbName = `card-adjust-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
  await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '10000000' });
  accountId = (await s.accounts.list())[0]!.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await deleteDB(dbName);
});

/** Tarjeta con 2 % MV, pago el 18 y corte el 28; «Avance» de 1.200.000 a 12 cuotas desde el 18 de agosto. */
async function setup() {
  expect(await s.cards.createCard({ name: 'Visa', dueDay: 18, cutDay: 28, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2' })).toEqual({ ok: true });
  const cardId = (await s.cards.list())[0]!.id;
  expect(await s.cards.addPurchase({ cardId, description: 'Avance', amount: '1200000', installments: 12, purchaseDate: '2026-07-05', firstDueDate: '2026-08-18' })).toEqual({ ok: true });
  const purchaseId = (await db.getAll('cardPurchases'))[0]!.id;
  return { cardId, purchaseId };
}

/** Paga el mínimo del extracto ese día con el pago único. */
async function payMinimum(cardId: string, paymentId: string, day: string, extra = 0n) {
  at(day);
  const shortcuts = await s.cards.paymentShortcuts(cardId, day);
  if (!shortcuts.ok) throw new Error(shortcuts.error);
  const amount = (BigInt(shortcuts.thisMonth) + extra).toString();
  expect(await s.cards.payCard(cardId, { paymentId, amount, paidOn: day, fromAccountId: accountId })).toEqual({ ok: true });
}

const card = async () => (await s.cards.list())[0]!;
/** Saldo de cada cuenta hoy (sin compromisos): cuadrar no debe moverlo. */
const balances = async () => (await s.summary.projection(now.toISOString().slice(0, 10))).accounts.map((a) => a.balance);

describe('cuadrar una compra con el extracto', () => {
  it('guarda el ajuste, marca la compra y el mínimo sale del extracto; ninguna cuenta cambia ni se crea un movimiento', async () => {
    const { cardId, purchaseId } = await setup();
    await payMinimum(cardId, 'p1', '2026-08-18');
    at('2026-09-02');
    const accountsBefore = await balances();
    const movementsBefore = await db.count('transactions');

    expect(await s.cards.adjustPurchase(purchaseId, STATEMENT)).toEqual({ ok: true });

    const view = await card();
    expect(view.purchases[0]).toMatchObject({ adjustedOn: '2026-09-02', locked: true, paidCount: 0, installmentCount: 11, next: { number: 1, dueDate: '2026-09-18', capital: '100000' } });
    expect(view.statement).toMatchObject({ dueDate: '2026-09-18', minimumPayment: '121300', interest: '21300', installments: '100000' });
    expect(view.debt).toBe('1100000');
    expect(view.nextDueDate).toBe('2026-09-18');
    expect(await balances()).toEqual(accountsBefore);
    expect(await db.count('transactions')).toBe(movementsBefore);
    expect((await db.get('cardPurchases', purchaseId))!.adjustment).toEqual({
      madeOn: '2026-09-02T00:00:00.000Z',
      afterSeq: 1,
      dueDate: '2026-09-18T00:00:00.000Z',
      capital: '100000',
      interest: '21300',
      balance: '1000000',
      remaining: 10,
      nextDueDate: '2026-10-18T00:00:00.000Z',
      dueDayAnchor: 18,
    });
  });

  it('una cuota del extracto solo de intereses no cuenta como pagada: «cuota 1 de 3» y faltan 3', async () => {
    const { purchaseId } = await setup();
    at('2026-08-02');
    await s.cards.adjustPurchase(purchaseId, { capital: '0', interest: '9000', balance: '330000', remaining: 3, nextDueDate: '2026-09-18' });
    expect((await card()).purchases[0]).toMatchObject({ paidCount: 0, installmentCount: 3, next: { number: 1, dueDate: '2026-09-18', capital: '110000' } });
  });

  it('la tarjeta y la proyección (Inicio) numeran igual las cuotas de una compra cuadrada', async () => {
    const { purchaseId } = await setup();
    at('2026-08-02');
    const labels = async () => {
      const { next, installmentCount } = (await card()).purchases[0]!;
      const commitments = (await s.summary.projection('2027-12-31')).commitments.filter((c) => c.scheduledExpenseId === purchaseId);
      return { view: `cuota ${next!.number}/${installmentCount}`, projection: commitments.find((c) => c.date === next!.dueDate)?.description, all: commitments.map((c) => c.description) };
    };
    await s.cards.adjustPurchase(purchaseId, { capital: '0', interest: '9000', balance: '330000', remaining: 3, nextDueDate: '2026-09-18' });
    expect(await labels()).toEqual({
      view: 'cuota 1/3',
      projection: 'Avance (cuota 1/3)',
      all: ['Avance (intereses del extracto)', 'Avance (cuota 1/3)', 'Avance (cuota 2/3)', 'Avance (cuota 3/3)'],
    });
    // Un saldo tan chico que deja cuotas sin capital: igual se cuentan todas, en la tarjeta y en Inicio.
    await s.cards.adjustPurchase(purchaseId, { capital: '50000', interest: '0', balance: '2', remaining: 3, nextDueDate: '2026-09-18' });
    expect((await card()).purchases[0]).toMatchObject({ installmentCount: 4 });
  });

  it('la fecha límite que muestra el formulario es la misma con que se guarda el ajuste, la de hoy', async () => {
    const { purchaseId } = await setup();
    at('2026-09-18');
    expect(s.cards.statementDueDate(18)).toBe('2026-09-18');
    at('2026-09-19');
    expect(s.cards.statementDueDate(18)).toBe('2026-10-18');
    await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, nextDueDate: '2026-11-18' });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment!.dueDate).toBe('2026-10-18T00:00:00.000Z');
  });

  it('el antes y el después muestran lo que la compra suma al mínimo y a la deuda, sin escribir nada', async () => {
    const { cardId, purchaseId } = await setup();
    await payMinimum(cardId, 'p1', '2026-08-18');
    at('2026-09-02');
    const result = await s.cards.previewAdjustment(purchaseId, STATEMENT);
    expect(result).toEqual({
      ok: true,
      preview: { dueDate: '2026-09-18', before: { minimum: '122000', debt: '1100000' }, after: { minimum: '121300', debt: '1100000' } },
    });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment ?? null).toBeNull();
  });

  it('rechaza datos que no cuadran, con mensajes claros', async () => {
    const { purchaseId } = await setup();
    at('2026-09-02');
    expect(await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, remaining: 0 })).toEqual({ ok: false, error: expect.stringMatching(/cuotas que faltan/) });
    expect(await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, nextDueDate: '2026-09-18' })).toEqual({ ok: false, error: expect.stringMatching(/después de la fecha límite/) });
    expect(await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, interest: '-1' })).toMatchObject({ ok: false });
    expect(await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, balance: '99999999999999999999' })).toEqual({ ok: false, error: expect.stringMatching(/demasiado grande/) });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment ?? null).toBeNull();
  });

  it('volver a cuadrar reemplaza el ajuste', async () => {
    const { purchaseId } = await setup();
    at('2026-09-02');
    await s.cards.adjustPurchase(purchaseId, STATEMENT);
    await s.cards.adjustPurchase(purchaseId, { ...STATEMENT, interest: '20000' });
    expect((await card()).statement?.minimumPayment).toBe('120000');
  });

  it('quitar el ajuste devuelve la tarjeta exactamente como estaba', async () => {
    const { cardId, purchaseId } = await setup();
    await payMinimum(cardId, 'p1', '2026-08-18');
    at('2026-09-02');
    const before = await card();
    await s.cards.adjustPurchase(purchaseId, STATEMENT);
    expect(await s.cards.removeAdjustment(purchaseId)).toEqual({ ok: true });
    expect(await card()).toEqual(before);
    expect(await s.cards.removeAdjustment(purchaseId)).toEqual({ ok: true }); // Segundo toque: nada que hacer.
  });

  it('no deja quitar el ajuste si un pago posterior tocó la compra, y dice qué deshacer', async () => {
    const { cardId, purchaseId } = await setup();
    at('2026-09-02');
    await s.cards.adjustPurchase(purchaseId, STATEMENT);
    await payMinimum(cardId, 'p1', '2026-09-10');
    expect(await s.cards.removeAdjustment(purchaseId)).toEqual({ ok: false, error: expect.stringMatching(/Deshacer último pago de la tarjeta/) });
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'p1' })).toEqual({ ok: true });
    expect(await s.cards.removeAdjustment(purchaseId)).toEqual({ ok: true });
  });

  it('no deja deshacer un pago anterior al ajuste que tocó la compra', async () => {
    const { cardId, purchaseId } = await setup();
    await payMinimum(cardId, 'p1', '2026-08-18');
    at('2026-09-02');
    await s.cards.adjustPurchase(purchaseId, STATEMENT);
    const accountsBefore = await balances();
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'p1' })).toEqual({ ok: false, error: expect.stringMatching(REMOVE_FIRST) });
    expect(await balances()).toEqual(accountsBefore);
    expect(await s.cards.removeAdjustment(purchaseId)).toEqual({ ok: true });
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'p1' })).toEqual({ ok: true });
  });

  it('deshacer un pago anterior que no tocó la compra cuadrada sí se puede, y los pagos nuevos cuentan para ella', async () => {
    const { cardId, purchaseId } = await setup();
    await s.cards.addPurchase({ cardId, description: 'Mercado', amount: '50000', installments: 1, purchaseDate: '2026-08-20', firstDueDate: '2026-09-18' });
    // Un pago viejo que solo tocó el mercado.
    at('2026-09-02');
    const marketOnly = (await db.getAll('cardPurchases')).find((p) => p.description === 'Mercado')!.id;
    await db.put('cardPayments', {
      id: 'solo-mercado',
      cardId,
      seq: 1,
      paidOn: '2026-08-01T00:00:00.000Z',
      fromAccountId: accountId,
      total: '50000',
      currency: 'COP',
      extraMode: null,
      allocations: [{ kind: 'INSTALLMENT', purchaseId: marketOnly, number: 1, interest: '0', capital: '50000' }],
      transactionIds: [],
    });
    // Se cuadra después de ese pago: afterSeq = 1.
    expect(await s.cards.adjustPurchase(purchaseId, { capital: '0', interest: '9000', balance: '330000', remaining: 3, nextDueDate: '2026-10-18' })).toEqual({ ok: true });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment!.afterSeq).toBe(1);
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'solo-mercado' })).toEqual({ ok: true });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment!.afterSeq).toBe(0);
    await payMinimum(cardId, 'p2', '2026-09-10');
    expect((await card()).purchases.find((p) => p.id === purchaseId)!.interestOwed).toBe('0');
  });

  it('los pagos y deshacer del sistema anterior no tocan una compra cuadrada', async () => {
    const { purchaseId } = await setup();
    at('2026-08-02');
    await s.cards.adjustPurchase(purchaseId, { capital: '0', interest: '9000', balance: '330000', remaining: 3, nextDueDate: '2026-09-18' });
    const pay = { fromAccountId: accountId, paidOn: '2026-08-02' };
    expect(await s.cards.payInstallment(purchaseId, pay)).toEqual({ ok: false, error: expect.stringMatching(/Pagar tarjeta/) });
    expect(await s.cards.settle(purchaseId, pay)).toEqual({ ok: false, error: expect.stringMatching(/Pagar tarjeta/) });
    expect(await s.cards.undoLastPayment(purchaseId)).toEqual({ ok: false, error: expect.stringMatching(/cuadrada/) });
  });

  it('una compra cuadrada no cambia de monto, cuotas ni fechas', async () => {
    const { cardId, purchaseId } = await setup();
    at('2026-08-02');
    await s.cards.adjustPurchase(purchaseId, { capital: '0', interest: '9000', balance: '330000', remaining: 3, nextDueDate: '2026-09-18' });
    const edit = { cardId, description: 'Avance', amount: '1300000', installments: 12, purchaseDate: '2026-07-05', firstDueDate: '2026-08-18' };
    expect(await s.cards.updatePurchase(purchaseId, edit)).toMatchObject({ ok: false });
    expect(await s.cards.updatePurchase(purchaseId, { ...edit, amount: '1200000', description: 'Avance a cuenta' })).toEqual({ ok: true });
    expect((await db.get('cardPurchases', purchaseId))!.adjustment).toBeTruthy();
  });

  it('una compra liquidada no se cuadra', async () => {
    const { purchaseId } = await setup();
    at('2026-08-02');
    await s.cards.settle(purchaseId, { fromAccountId: accountId, paidOn: '2026-08-02' });
    expect(await s.cards.adjustPurchase(purchaseId, STATEMENT)).toEqual({ ok: false, error: expect.stringMatching(/liquidada/) });
  });

  it('cuadrar no lee la base más veces que editar una compra', async () => {
    const { cardId, purchaseId } = await setup();
    at('2026-08-02');
    const spy = vi.spyOn(db, 'transaction');
    await s.cards.updatePurchase(purchaseId, { cardId, description: 'Avance', amount: '1200000', installments: 12, purchaseDate: '2026-07-05', firstDueDate: '2026-08-18' });
    const reads = (calls: typeof spy.mock.calls) => calls.filter(([, mode]) => mode !== 'readwrite').length;
    const editing = reads(spy.mock.calls);
    spy.mockClear();
    await s.cards.adjustPurchase(purchaseId, STATEMENT);
    expect(reads(spy.mock.calls)).toBeLessThanOrEqual(editing);
  });
});
