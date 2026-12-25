import { cardCommitments, startOfDayUTC } from '@finanzas/domain';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { IdbCardPaymentRepository } from '@/data/idb-card.repository';
import { createServices, type AppServices } from './create-services';
import { SAMPLE_PREFIX } from './sample-data';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let accountId = '';
let now = new Date('2026-03-10T15:00:00Z');

/** 15 de abril a las 8 p. m. en Colombia: en UTC ya es 16 de abril. */
const APRIL_15_8PM = new Date('2026-04-16T01:00:00Z');
const MAY_10 = new Date('2026-05-10T17:00:00Z');

const LEGACY = 'Esta tarjeta ya usa el pago único. Para corregir, usa «Deshacer último pago de la tarjeta».';
const IN_PAYMENT = 'Este pago es parte de un pago de tarjeta. Para deshacerlo, usa «Deshacer último pago de la tarjeta».';
const INTEREST = 'Intereses y manejo';

beforeEach(async () => {
  now = new Date('2026-03-10T15:00:00Z');
  dbName = `card-pay-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
  await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '10000000' });
  accountId = (await s.accounts.list())[0]!.id;
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

/** Tarjeta con 2 % MV, día de pago 15; la compra «Nevera» de 1.200.000 a 12 cuotas: la 1 vale 100.000 + 24.000 el 15 de abril. */
async function setup(over: Record<string, unknown> = {}) {
  expect(await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2', ...over })).toEqual({ ok: true });
  const cardId = (await s.cards.list())[0]!.id;
  expect(
    await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar' }),
  ).toEqual({ ok: true });
  const purchaseId = (await db.getAll('cardPurchases'))[0]!.id;
  now = APRIL_15_8PM;
  return { cardId, purchaseId };
}

/** Un pago de 324.000 tal como lo guardaba la versión anterior: la cuota 1 completa y 200.000 de plata de más. */
async function seedOldPayment(cardId: string, purchaseId: string, extraMode: 'SHORTEN' | 'LOWER') {
  await db.put('cardPayments', {
    id: 'viejo-1',
    cardId,
    seq: 1,
    paidOn: '2026-04-15T00:00:00.000Z',
    fromAccountId: accountId,
    total: '324000',
    currency: 'COP',
    extraMode,
    allocations: [
      { kind: 'INSTALLMENT', purchaseId, number: 1, interest: '24000', capital: '100000' },
      { kind: 'EXTRA', purchaseId, capital: '200000' },
    ],
    transactionIds: [],
  });
}

/** El mismo pago viejo con los dos movimientos que dejaba: capital con la plata de más (300.000) e interés (24.000). */
async function seedOldPaymentWithMovements(cardId: string, purchaseId: string, extraMode: 'SHORTEN' | 'LOWER') {
  await seedOldPayment(cardId, purchaseId, extraMode);
  const transactionIds = ['pt-viejo-1-01', 'pt-viejo-1-02'];
  const date = '2026-04-15T00:00:00.000Z';
  const base = { type: 'EXPENSE' as const, currency: 'COP', date, accountId, fromAccountId: null, toAccountId: null, accountDates: [`${accountId}|${date}`] };
  await db.put('transactions', { ...base, id: transactionIds[0]!, amount: '300000', description: 'Nevera (pago de tarjeta)', category: 'Hogar' });
  await db.put('transactions', { ...base, id: transactionIds[1]!, amount: '24000', description: 'Intereses Nevera', category: INTEREST });
  await db.put('cardPayments', { ...(await db.get('cardPayments', 'viejo-1'))!, transactionIds });
  s.bus.emit(); // Se escribió directo en la base: sin el aviso, el saldo memorizado quedaría viejo.
}

const input = (over: Record<string, unknown> = {}) => ({ paymentId: 'pago-1', amount: '50000', paidOn: '2026-04-15', fromAccountId: accountId, ...over });
const movements = async () =>
  (await db.getAll('transactions'))
    .filter((t) => t.id.startsWith('pt-'))
    .map((t) => ({ id: t.id, amount: t.amount, category: t.category, description: t.description, accountId: t.accountId, date: t.date }));
const balance = async () => (await s.summary.projection('2026-04-15')).netWorth.amount;
const state = async () => ({
  projection: await s.summary.projection('2026-12-31'),
  debt: await s.cards.debtSummary(),
  rows: (await db.getAll('transactions')).map((t) => t.id).sort(),
});

describe('payCard: reparte un pago y lo guarda en una sola escritura', () => {
  it('pago parcial: primero el interés, luego el capital; movimientos con ids, categorías y descripciones', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input())).toEqual({ ok: true });
    expect(await movements()).toEqual([
      { id: 'pt-pago-1-01', amount: '26000', category: 'Hogar', description: 'Nevera (pago de tarjeta)', accountId, date: '2026-04-15T00:00:00.000Z' },
      { id: 'pt-pago-1-02', amount: '24000', category: INTEREST, description: 'Intereses Nevera', accountId, date: '2026-04-15T00:00:00.000Z' },
    ]);
    const [event] = await new IdbCardPaymentRepository(db).findByCard(cardId);
    expect(event).toMatchObject({ id: 'pago-1', cardId, seq: 1, fromAccountId: accountId, transactionIds: ['pt-pago-1-01', 'pt-pago-1-02'] });
    expect(event!.total.amount).toBe(50_000n);
    expect(event!.extraMode).toBeUndefined();
  });

  it('pago exacto de la cuota', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input({ amount: '124000' }))).toEqual({ ok: true });
    expect((await movements()).map((m) => [m.id, m.amount])).toEqual([['pt-pago-1-01', '100000'], ['pt-pago-1-02', '24000']]);
    expect((await s.cards.debtSummary()).debt).toBe('1100000');
  });

  it('los movimientos de valor cero no se crean', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input({ amount: '24000' }))).toEqual({ ok: true });
    expect((await movements()).map((m) => [m.id, m.amount, m.description])).toEqual([['pt-pago-1-01', '24000', 'Intereses Nevera']]);
  });

  it('plata de más, como el banco: la cuota del pago siguiente y lo demás baja las cuotas que siguen; un solo capital por compra', async () => {
    const { cardId, purchaseId } = await setup();
    expect(await s.cards.payCard(cardId, input({ amount: '324000' }))).toEqual({ ok: true });
    // 124.000 de la cuota 1, 100.000 a la cuota 2 (15 may) y 100.000 bajan las 10 que siguen de 100.000 a 90.000.
    const [event] = await new IdbCardPaymentRepository(db).findByCard(cardId);
    expect(event!.extraMode).toBe('LOWER');
    expect(event!.allocations.filter((a) => a.kind === 'EXTRA').map((a) => a.kind === 'EXTRA' && [a.purchaseId, a.capital.amount])).toEqual([[purchaseId, 100_000n]]);
    // Los movimientos suman exactamente el pago: la plata que baja las cuotas también sale de la cuenta.
    expect((await movements()).map((m) => [m.id, m.amount, m.category])).toEqual([['pt-pago-1-01', '300000', 'Hogar'], ['pt-pago-1-02', '24000', INTEREST]]);
    expect((await s.cards.debtSummary()).debt).toBe('900000');
    // La 2 sigue en su fecha y solo debe su interés (2 % de 900.000); la 3 ya baja a 90.000.
    const commitments = (await s.summary.projection('2027-12-31')).commitments.filter((c) => c.scheduledExpenseId === purchaseId);
    expect(commitments).toHaveLength(11);
    expect(commitments.slice(0, 3).map((c) => [c.description, c.date, c.amount.amount])).toEqual([
      ['Nevera (cuota 2/12)', '2026-05-15', '18000'],
      ['Nevera (cuota 3/12)', '2026-06-15', '108000'],
      ['Nevera (cuota 4/12)', '2026-07-15', '106200'],
    ]);
  });

  it('un pago viejo con plata de más terminando antes se sigue leyendo igual', async () => {
    const { cardId, purchaseId } = await setup();
    await seedOldPayment(cardId, purchaseId, 'SHORTEN');
    const [event] = await new IdbCardPaymentRepository(db).findByCard(cardId);
    expect(event!.extraMode).toBe('SHORTEN');
    expect((await s.cards.debtSummary()).debt).toBe('900000');
    const commitments = (await s.summary.projection('2027-12-31')).commitments.filter((c) => c.scheduledExpenseId === purchaseId);
    expect(commitments).toHaveLength(9);
    expect(commitments[0]!.description).toBe('Nevera (cuota 2/10)');
    expect((await s.cards.list())[0]!.purchases[0]).toMatchObject({ paidCount: 1, installmentCount: 10, next: { number: 2, dueDate: '2026-05-15', capital: '100000' } });
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-15')).toEqual({ ok: true, thisMonth: '0', max: '900000' });
    now = MAY_10;
    expect(await s.cards.paymentShortcuts(cardId, '2026-05-10')).toEqual({ ok: true, thisMonth: '118000', max: '918000' });
  });

  it('un pago viejo con plata de más bajando la cuota se sigue leyendo igual', async () => {
    const { cardId, purchaseId } = await setup();
    await seedOldPayment(cardId, purchaseId, 'LOWER');
    const [event] = await new IdbCardPaymentRepository(db).findByCard(cardId);
    expect(event!.extraMode).toBe('LOWER');
    const commitments = (await s.summary.projection('2027-12-31')).commitments.filter((c) => c.scheduledExpenseId === purchaseId);
    expect(commitments).toHaveLength(11);
    // 900.000 / 11 = 81.818 (las 2 primeras llevan 81.819) + interés sobre 900.000 al 2 %.
    expect(commitments[0]!.amount.amount).toBe(String(81_819 + 18_000));
    expect((await s.cards.list())[0]!.purchases[0]).toMatchObject({ paidCount: 1, installmentCount: 12, next: { number: 2, dueDate: '2026-05-15', capital: '81819' } });
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-15')).toEqual({ ok: true, thisMonth: '0', max: '900000' });
    now = MAY_10;
    expect(await s.cards.paymentShortcuts(cardId, '2026-05-10')).toEqual({ ok: true, thisMonth: '99819', max: '918000' });
  });

  it('con manejo: un movimiento por cada cuota de manejo pagada', async () => {
    const { cardId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    expect(await s.cards.payCard(cardId, input({ amount: '142000' }))).toEqual({ ok: true });
    expect((await movements()).map((m) => [m.id, m.amount, m.category, m.description])).toEqual([
      ['pt-pago-1-01', '100000', 'Hogar', 'Nevera (pago de tarjeta)'],
      ['pt-pago-1-02', '24000', INTEREST, 'Intereses Nevera'],
      ['pt-pago-1-03', '18000', INTEREST, 'Manejo Visa (marzo 2026)'],
    ]);
  });

  it('recorta las descripciones a 160 caracteres', async () => {
    const { cardId, purchaseId } = await setup();
    const long = 'N'.repeat(160);
    expect(await s.cards.updatePurchase(purchaseId, { cardId, description: long, amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar' })).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ amount: '124000' }))).toEqual({ ok: true });
    const [capital, interest] = await movements();
    expect(capital!.description).toBe(`${'N'.repeat(160 - ' (pago de tarjeta)'.length)} (pago de tarjeta)`);
    expect(interest!.description).toBe(`Intereses ${long}`.slice(0, 160));
  });

  it('el saldo de la cuenta baja exactamente lo pagado', async () => {
    const { cardId } = await setup();
    const before = await balance();
    await s.cards.payCard(cardId, input({ amount: '50000' }));
    expect(BigInt(await balance())).toBe(BigInt(before) - 50_000n);
  });

  it('doble toque con el mismo id: un solo pago', async () => {
    const { cardId } = await setup();
    const [a, b] = await Promise.all([s.cards.payCard(cardId, input()), s.cards.payCard(cardId, input())]);
    expect(a).toEqual({ ok: true });
    expect(b.ok).toBe(true);
    expect(await s.cards.payCard(cardId, input())).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(1);
    expect((await movements()).length).toBe(2);
  });

  it('un segundo pago lleva el orden siguiente', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    expect(await s.cards.payCard(cardId, input({ paymentId: 'pago-2', amount: '74000' }))).toEqual({ ok: true });
    expect((await new IdbCardPaymentRepository(db).findByCard(cardId)).map((p) => [p.id, p.seq])).toEqual([['pago-1', 1], ['pago-2', 2]]);
    expect((await s.cards.debtSummary()).debt).toBe('1100000');
  });
});

describe('payCard: validaciones', () => {
  it('monto: mayor que cero y hasta el máximo, con el mensaje del dominio', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input({ amount: '0' }))).toEqual({ ok: false, error: 'El pago debe ser mayor que cero.' });
    expect(await s.cards.payCard(cardId, input({ amount: '1224001' }))).toEqual({ ok: false, error: 'El máximo que puedes pagar es $1.224.000.' });
    expect(await s.cards.payCard(cardId, input({ amount: '1224000' }))).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(1);
  });

  it('un pago nuevo con plata de más después del pago siguiente se guarda con «bajar la cuota» (LOWER); sin ella, sin modo', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input())).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ paymentId: 'pago-2', amount: '274000' }))).toEqual({ ok: true });
    const rows = await db.getAll('cardPayments');
    expect(rows.map((p) => [p.id, p.extraMode])).toEqual([['pago-1', null], ['pago-2', 'LOWER']]);
    expect(rows.map((p) => p.allocations.map((a) => a.kind))).toEqual([['INSTALLMENT'], ['INSTALLMENT', 'INSTALLMENT', 'EXTRA']]);
  });

  it('fechas por el día de Colombia: a las 8 p. m. del 15 el pago cuenta para el 15, y el 16 aún es futuro', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, input({ paidOn: '2026-04-16' }))).toEqual({ ok: false, error: 'La fecha del pago no puede ser futura.' });
    expect(await s.cards.payCard(cardId, input({ paidOn: '2026-04-15' }))).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ paymentId: 'pago-2', paidOn: '2026-04-14' }))).toEqual({
      ok: false,
      error: 'La fecha del pago no puede ser anterior al último pago de esta tarjeta.',
    });
  });

  it('cuenta y tarjeta deben existir; el id del pago debe ser válido', async () => {
    const { cardId } = await setup();
    expect((await s.cards.payCard(cardId, input({ fromAccountId: 'no-existe' }))).ok).toBe(false);
    expect(await s.cards.payCard('no-existe', input())).toEqual({ ok: false, error: 'No encontramos esa tarjeta.' });
    for (const paymentId of ['', 'con espacio', 'x'.repeat(81)]) {
      expect(await s.cards.payCard(cardId, input({ paymentId }))).toEqual({ ok: false, error: 'No pudimos registrar el pago. Cierra el formulario y ábrelo de nuevo.' });
    }
    expect(await db.count('cardPayments')).toBe(0);
    expect(await movements()).toEqual([]);
  });

  it('no pasa del tope de pagos de tarjeta que una copia puede recuperar', async () => {
    const { cardId } = await setup();
    vi.spyOn(IdbCardPaymentRepository.prototype, 'count').mockResolvedValue(20_000);
    expect(await s.cards.payCard(cardId, input())).toEqual({ ok: false, error: 'Llegaste al máximo de 20.000 pagos de tarjeta.' });
    vi.restoreAllMocks();
  });
});

describe('previewCardPayment', () => {
  it('desglosa el pago con el día de Colombia y dice el máximo', async () => {
    const { cardId, purchaseId } = await setup();
    const result = await s.cards.previewCardPayment(cardId, { amount: '324000', paidOn: '2026-04-15', fromAccountId: accountId });
    expect(result).toEqual({
      ok: true,
      preview: {
        total: '324000',
        max: '1224000',
        fees: [],
        purchases: [
          {
            purchaseId,
            description: 'Nevera',
            commission: '0',
            interest: '24000',
            capital: '100000',
            advanceCapital: '100000',
            advanceDueDates: ['2026-05-15'],
            extra: '100000',
            lowered: { count: 10, amount: '90000' },
            paidOff: false,
          },
        ],
        pending: '0',
        dueSoon: null,
        signature: `324000|2026-04-15|I:${purchaseId}:1:24000:100000|I:${purchaseId}:2:0:100000|E:${purchaseId}:100000`,
      },
    });
  });

  it('devuelve el error en palabras simples', async () => {
    const { cardId } = await setup();
    expect(await s.cards.previewCardPayment(cardId, { amount: '9999999', paidOn: '2026-04-15', fromAccountId: accountId })).toEqual({
      ok: false,
      error: 'El máximo que puedes pagar es $1.224.000.',
    });
    expect(await s.cards.previewCardPayment(cardId, { amount: '1000', paidOn: '2026-04-16', fromAccountId: accountId })).toEqual({
      ok: false,
      error: 'La fecha del pago no puede ser futura.',
    });
  });
});

describe('undoLastCardPayment', () => {
  it('vuelve exactamente al estado anterior: deuda, compromisos y saldos', async () => {
    const { cardId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    await s.cards.payCard(cardId, input({ amount: '142000' }));
    const before = await state();
    await s.cards.payCard(cardId, input({ paymentId: 'pago-2', amount: '300000' }));
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await state()).toEqual(before);
    expect((await new IdbCardPaymentRepository(db).findByCard(cardId)).map((p) => p.id)).toEqual(['pago-1']);
  });

  it('deshacer el primer pago vuelve a la regla anterior (idéntico a no haber pagado)', async () => {
    const { cardId } = await setup();
    const before = await state();
    await s.cards.payCard(cardId, input());
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await state()).toEqual(before);
    expect(await db.count('cardPayments')).toBe(0);
  });

  it('un pago que baja cuotas (EXTRA): al deshacerlo, los atajos, la tarjeta y los saldos quedan como estaban y no queda ningún movimiento', async () => {
    const { cardId } = await setup();
    const shortcuts = () => s.cards.paymentShortcuts(cardId, '2026-04-15');
    const before = { shortcuts: await shortcuts(), state: await state() };
    expect(await s.cards.payCard(cardId, input({ amount: '324000' }))).toEqual({ ok: true });
    expect((await db.getAll('cardPayments'))[0]!.extraMode).toBe('LOWER');
    expect(await shortcuts()).toEqual({ ok: true, thisMonth: '0', max: '900000' });
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect({ shortcuts: await shortcuts(), state: await state() }).toEqual(before);
    expect(await movements()).toEqual([]);
  });

  it.each(['SHORTEN', 'LOWER'] as const)('un pago viejo con plata de más (%s): deshacerlo restaura todo y borra sus movimientos', async (extraMode) => {
    const { cardId, purchaseId } = await setup();
    const shortcuts = () => s.cards.paymentShortcuts(cardId, '2026-04-15');
    const before = { shortcuts: await shortcuts(), state: await state(), cards: await s.cards.list() };
    await seedOldPaymentWithMovements(cardId, purchaseId, extraMode);
    expect((await s.cards.debtSummary()).debt).toBe('900000');
    expect(BigInt(await balance())).toBe(BigInt(before.state.projection.netWorth.amount) - 324_000n);
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'viejo-1' })).toEqual({ ok: true });
    expect({ shortcuts: await shortcuts(), state: await state(), cards: await s.cards.list() }).toEqual(before);
    expect(await movements()).toEqual([]);
    expect(await db.count('cardPayments')).toBe(0);
  });

  it.each(['SHORTEN', 'LOWER'] as const)('repetir un pago viejo (%s) desde su cuenta no hace nada; desde otra avisa, y se puede deshacer igual', async (extraMode) => {
    const { cardId, purchaseId } = await setup();
    const before = await state();
    await seedOldPaymentWithMovements(cardId, purchaseId, extraMode);
    const saved = { state: await state(), payments: await db.getAll('cardPayments') };
    const again = input({ paymentId: 'viejo-1', amount: '324000' });
    expect(await s.cards.payCard(cardId, again)).toEqual({ ok: true });
    expect((await s.cards.payCard(cardId, { ...again, fromAccountId: 'otra' })).ok).toBe(false);
    expect({ state: await state(), payments: await db.getAll('cardPayments') }).toEqual(saved);
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'viejo-1' })).toEqual({ ok: true });
    expect(await state()).toEqual(before);
  });

  it('un segundo toque no deshace otro pago', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    await s.cards.payCard(cardId, input({ paymentId: 'pago-2', amount: '1000' }));
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'pago-2' })).toEqual({ ok: true });
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'pago-2' })).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(1);
  });

  it('sin pagos nuevos avisa', async () => {
    const { cardId } = await setup();
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: false, error: 'Esta tarjeta no tiene pagos para deshacer.' });
  });
});

describe('pagos y deshacer del sistema anterior', () => {
  it('funcionan mientras la tarjeta no tenga pagos nuevos', async () => {
    const { purchaseId } = await setup();
    expect(await s.cards.payInstallment(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.undoLastPayment(purchaseId)).toEqual({ ok: true });
  });

  it('con pagos nuevos se rechazan todos con el mismo mensaje', async () => {
    const { cardId, purchaseId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    expect(await s.cards.payInstallment(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.payFee(cardId, '2026-03', { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ amount: '1000' }))).toEqual({ ok: true });
    const rows = (await db.getAll('transactions')).length;
    const fail = { ok: false, error: LEGACY };
    expect(await s.cards.undoLastPayment(purchaseId)).toEqual(fail);
    expect(await s.cards.undoLastFee(cardId)).toEqual(fail);
    expect(await s.cards.payInstallment(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect(await s.cards.settle(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect(await s.cards.payFee(cardId, '2026-04', { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect((await db.getAll('transactions')).length).toBe(rows);
  });
});

describe('Historial: movimientos de un pago de tarjeta', () => {
  it('no se editan ni se borran mientras exista el pago', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    const item = (await s.transactions.page()).items.find((t) => t.id === 'pt-pago-1-01')!;
    expect(item.cardPayment).toEqual({ message: IN_PAYMENT, canDelete: false });
    expect(await s.transactions.remove('pt-pago-1-01')).toEqual({ ok: false, error: IN_PAYMENT });
    expect(await s.transactions.update('pt-pago-1-01', { type: 'EXPENSE', amount: '1', date: '2026-04-15', description: 'x', accountId })).toEqual({ ok: false, error: IN_PAYMENT });
  });

  it('si el pago ya no existe (se borró la tarjeta), se pueden borrar como huérfanos', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    expect(await s.cards.removeCard(cardId)).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(0);
    const item = (await s.transactions.get('pt-pago-1-01'))!;
    expect(item.cardPayment?.canDelete).toBe(true);
    expect(await s.transactions.remove('pt-pago-1-01')).toEqual({ ok: true });
  });
});

describe('borrar o editar una compra con pagos nuevos', () => {
  it('borrar la compra conserva sus pagos; el cálculo ignora lo que iba a ella', async () => {
    const { cardId, purchaseId } = await setup();
    await s.cards.addPurchase({ cardId, description: 'TV', amount: '600000', installments: 6, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar' });
    await s.cards.payCard(cardId, input());
    expect(await s.cards.removePurchase(purchaseId)).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(1);
    expect((await s.cards.debtSummary()).debt).toBe('600000');
    expect((await s.summary.projection('2026-12-31')).commitments.length).toBeGreaterThan(0);
    expect((await s.cards.previewCardPayment(cardId, { amount: '1000', paidOn: '2026-04-15', fromAccountId: accountId })).ok).toBe(true);
  });

  it('borrar una compra que recibió plata de más de un pago viejo: quedan el pago y sus movimientos, y la otra compra no cambia', async () => {
    const { cardId, purchaseId } = await setup();
    await s.cards.addPurchase({ cardId, description: 'TV', amount: '600000', installments: 6, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar', withoutInterest: true });
    const start = await balance();
    await seedOldPaymentWithMovements(cardId, purchaseId, 'SHORTEN');
    expect((await s.cards.debtSummary()).debt).toBe('1500000');
    expect(await s.cards.removePurchase(purchaseId)).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(1);
    expect((await movements()).map((m) => [m.id, m.amount])).toEqual([['pt-viejo-1-01', '300000'], ['pt-viejo-1-02', '24000']]);
    expect((await s.cards.debtSummary()).debt).toBe('600000');
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-15')).toEqual({ ok: true, thisMonth: '100000', max: '600000' });
    expect((await s.cards.list())[0]!.purchases).toMatchObject([{ description: 'TV', paidCount: 0, installmentCount: 6 }]);
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await balance()).toBe(start);
    expect(await movements()).toEqual([]);
  });

  it('editar: solo descripción y categoría', async () => {
    const { cardId, purchaseId } = await setup();
    await s.cards.payCard(cardId, input());
    const base = { cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar' };
    expect(await s.cards.updatePurchase(purchaseId, { ...base, amount: '1000000' })).toEqual({
      ok: false,
      error: 'Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría.',
    });
    expect(await s.cards.updatePurchase(purchaseId, { ...base, description: 'Nevera grande', category: 'Casa' })).toEqual({ ok: true });
  });
});

describe('Saldo Real y deuda', () => {
  it('sin pagos nuevos, los compromisos son exactamente los de hoy', async () => {
    const { cardId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000', cutDay: 30 });
    await s.cards.addPurchase({ cardId, description: 'TV', amount: '600000', installments: 6, purchaseDate: '2026-04-01', firstDueDate: '2026-05-15', category: 'Hogar' });
    const { IdbCreditCardRepository, IdbCardPurchaseRepository } = await import('@/data/idb-card.repository');
    const cards = await new IdbCreditCardRepository(db).findAll();
    const purchases = await new IdbCardPurchaseRepository(db).findAll();
    expect(purchases).toHaveLength(2);
    // Lo que daba la app antes de los pagos nuevos, calculado con la función de hoy.
    const expected = cardCommitments(cards, purchases, startOfDayUTC(new Date('2026-04-15T00:00:00Z')), new Date('2027-06-30T00:00:00Z'));
    expect(expected.length).toBeGreaterThan(10);
    const projection = await s.summary.projection('2027-06-30');
    expect(projection.commitments.map((c) => [c.scheduledExpenseId, c.description, c.date, c.amount.amount])).toEqual(
      expected.map((c) => [c.scheduledExpenseId, c.description, c.date.toISOString().slice(0, 10), c.amount.amount.toString()]),
    );
    expect((await s.cards.debtSummary()).debt).toBe('1800000');
  });

  it('con un pago parcial, resta solo lo que falta de la cuota', async () => {
    const { cardId, purchaseId } = await setup();
    const before = await s.summary.projection('2026-04-15');
    await s.cards.payCard(cardId, input());
    const after = await s.summary.projection('2026-04-15');
    const cuota1 = after.commitments.find((c) => c.scheduledExpenseId === purchaseId)!;
    expect([cuota1.description, cuota1.amount.amount]).toEqual(['Nevera (cuota 1/12)', '74000']);
    expect(BigInt(after.committed.amount)).toBe(BigInt(before.committed.amount) - 50_000n);
    expect(after.availableBalance).toEqual(before.availableBalance);
    expect((await s.cards.debtSummary()).debt).toBe('1174000');
  });
});

describe('quitar datos de ejemplo con pagos nuevos', () => {
  it('quita los pagos de ejemplo y sus movimientos; conserva los propios', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    await db.put('creditCards', { ...(await db.get('creditCards', cardId))!, id: `${SAMPLE_PREFIX}visa` });
    const own = (await db.get('cardPayments', 'pago-1'))!;
    await db.put('cardPayments', { ...own, id: `${SAMPLE_PREFIX}p1`, cardId: `${SAMPLE_PREFIX}visa`, transactionIds: [`pt-${SAMPLE_PREFIX}p1-01`] });
    await db.put('transactions', { ...(await db.get('transactions', 'pt-pago-1-01'))!, id: `pt-${SAMPLE_PREFIX}p1-01` });
    await db.put('cardPayments', { ...own, id: 'mine-on-demo-card', cardId: `${SAMPLE_PREFIX}visa`, seq: 2, transactionIds: [] });
    expect(await s.data.removeSample()).toEqual({ ok: true });
    expect((await db.getAll('cardPayments')).map((p) => p.id)).toEqual(['pago-1']);
    expect((await db.getAll('transactions')).map((t) => t.id).filter((id) => id.startsWith('pt-'))).toEqual(['pt-pago-1-01', 'pt-pago-1-02']);
  });
});

describe('editar una tarjeta con pagos nuevos', () => {
  const CUT_LOCKED = 'Esta tarjeta ya tiene pagos con el pago único. Para cambiar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».';
  const card = { name: 'Visa', dueDay: 15, paymentAccountId: '', feeKind: 'NONE' as const, rateBasis: 'MV' as const, rateText: '2' };

  it('no deja cambiar el día de corte (cambiaría el interés ya repartido); lo demás sí', async () => {
    const { cardId } = await setup();
    await s.cards.payCard(cardId, input());
    expect(await s.cards.updateCard(cardId, { ...card, paymentAccountId: accountId, cutDay: 30 })).toEqual({ ok: false, error: CUT_LOCKED });
    expect(await s.cards.updateCard(cardId, { ...card, paymentAccountId: accountId, name: 'Visa oro' })).toEqual({ ok: true });
  });

  it('sin pagos nuevos se cambia como siempre', async () => {
    const { cardId } = await setup();
    expect(await s.cards.updateCard(cardId, { ...card, paymentAccountId: accountId, cutDay: 30 })).toEqual({ ok: true });
  });
});

describe('quitar datos de ejemplo no deja un historial de pagos a medias', () => {
  it('si una tarjeta propia tiene pagos desde una cuenta de ejemplo, no quita nada y lo dice', async () => {
    const { cardId } = await setup();
    await db.put('accounts', { id: `${SAMPLE_PREFIX}banco`, name: 'Banco de ejemplo', type: 'BANK', initialBalance: '5000000', currency: 'COP' });
    expect(await s.cards.payCard(cardId, input({ amount: '124000', fromAccountId: `${SAMPLE_PREFIX}banco` }))).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ paymentId: 'pago-2', amount: '200000' }))).toEqual({ ok: true });
    const before = { payments: await db.count('cardPayments'), rows: await db.count('transactions'), accounts: await db.count('accounts') };

    expect(await s.data.removeSample()).toEqual({
      ok: false,
      error: 'Antes de quitar los datos de ejemplo, deshaz los pagos de la tarjeta «Visa» hechos desde una cuenta de ejemplo.',
    });
    expect({ payments: await db.count('cardPayments'), rows: await db.count('transactions'), accounts: await db.count('accounts') }).toEqual(before);
    expect((await s.cards.list())[0]!.debt).toBe('900000');
  });
});

describe('pagos del sistema anterior que se cruzan con un pago único', () => {
  it('si el bloqueo se detecta al guardar, responden con el mensaje y no dicen que se guardó', async () => {
    const { cardId, purchaseId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    expect(await s.cards.payInstallment(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.payFee(cardId, '2026-03', { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, input({ amount: '1000' }))).toEqual({ ok: true });
    // La revisión previa no ve el pago único (como si se hubiera guardado justo después de leer).
    vi.spyOn(IdbCardPaymentRepository.prototype, 'countByCard').mockResolvedValue(0);
    const rows = await db.count('transactions');
    const fail = { ok: false, error: LEGACY };
    expect(await s.cards.payInstallment(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect(await s.cards.undoLastPayment(purchaseId)).toEqual(fail);
    expect(await s.cards.settle(purchaseId, { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect(await s.cards.payFee(cardId, '2026-04', { fromAccountId: accountId, paidOn: '2026-04-15' })).toEqual(fail);
    expect(await s.cards.undoLastFee(cardId)).toEqual(fail);
    vi.restoreAllMocks();
    expect(await db.count('transactions')).toBe(rows);
    expect((await db.getAll('cardPurchases'))[0]!.paidInstallments).toBe(1);
  });
});

describe('pago único que se cruza con un cambio en la tarjeta', () => {
  it('si una compra cambió entre el desglose y el guardado, avisa y no guarda', async () => {
    const { cardId, purchaseId } = await setup();
    const { IdbCardPurchaseRepository } = await import('@/data/idb-card.repository');
    const real = IdbCardPurchaseRepository.prototype.findByCard;
    // Lee la compra como estaba y, antes de guardar, otro toque paga una cuota con el sistema anterior.
    vi.spyOn(IdbCardPurchaseRepository.prototype, 'findByCard').mockImplementation(async function (this: InstanceType<typeof IdbCardPurchaseRepository>, id: string) {
      const before = await real.call(this, id);
      const row = (await db.get('cardPurchases', purchaseId))!;
      await db.put('cardPurchases', { ...row, paidInstallments: 1 });
      return before;
    });
    expect(await s.cards.payCard(cardId, input())).toEqual({ ok: false, error: 'La tarjeta cambió mientras registrabas el pago. Revisa el desglose e inténtalo de nuevo.' });
    vi.restoreAllMocks();
    expect(await db.count('cardPayments')).toBe(0);
    expect(await movements()).toEqual([]);
  });
});
