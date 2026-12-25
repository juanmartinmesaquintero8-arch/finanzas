import { CreditCard } from '@finanzas/domain';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { toCreditCard, toStoredCreditCard } from '@/data/mappers';
import { createServices, type AppServices } from './create-services';
import { CUT_CHANGE_WITH_PAYMENTS } from './cut-change-switch';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let now = new Date('2026-09-01T15:00:00Z');
let accountId = '';
let cardId = '';

const at = (day: string) => new Date(`${day}T15:00:00Z`);
const CUT_LOCKED = 'Esta tarjeta ya tiene pagos con el pago único. Para cambiar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».';
const CUT_REMOVAL_LOCKED = 'Esta tarjeta ya tiene pagos con el pago único. Para quitar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».';

beforeEach(async () => {
  now = at('2026-09-01');
  dbName = `cut-change-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  seq = 0;
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}`, cutChangeWithPayments: true });
  await s.accounts.create({ name: 'Banco', type: 'BANK', initialBalance: '20000000' });
  accountId = (await s.accounts.list())[0]!.id;
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const cardInput = (over: Record<string, unknown> = {}) => ({
  name: 'Visa Ejemplo',
  dueDay: 15,
  cutDay: 1,
  paymentAccountId: accountId,
  feeKind: 'FIXED_MONTHLY' as const,
  feeAmount: '18000',
  rateBasis: 'MV' as const,
  rateText: '2,1',
  ...over,
});

const card = async () => (await s.cards.list()).find((c) => c.id === cardId)!;

/** Paga el mínimo del extracto (más `extra`) el día dado. */
async function payOn(day: string, extra = 0n) {
  now = at(day);
  const minimum = BigInt((await card()).statement!.minimumPayment);
  const amount = (minimum + extra).toString();
  expect(await s.cards.payCard(cardId, { paymentId: `pago-${day}`, amount, paidOn: day, fromAccountId: accountId })).toEqual({ ok: true });
}

/** Tarjeta con corte 1 (mal escrito), dos compras y tres pagos; hoy es el 16 de diciembre. */
async function cardWithPayments() {
  expect(await s.cards.createCard(cardInput())).toEqual({ ok: true });
  cardId = (await s.cards.list())[0]!.id;
  await s.cards.addPurchase({ cardId, description: 'Televisor', amount: '1200000', installments: 6, purchaseDate: '2026-09-05', firstDueDate: '2026-10-15' });
  await s.cards.addPurchase({ cardId, description: 'Zapatos', amount: '300000', installments: 3, purchaseDate: '2026-10-20', firstDueDate: '2026-11-15' });
  await payOn('2026-10-15');
  await payOn('2026-11-14', 100_000n);
  await payOn('2026-12-15');
  now = at('2026-12-16');
}

describe('cambiar el día de corte de una tarjeta con pagos', () => {
  it('se guarda con el corte viejo en el historial y lo ya cortado no cambia', async () => {
    await cardWithPayments();
    const debt = await s.cards.debtSummary();
    const projection = await s.summary.projection('2027-01-14');
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });

    const row = (await db.getAll('creditCards'))[0]!;
    expect(row.cutDay).toBe(28);
    expect(row.cutHistory).toEqual([{ until: '2026-12-15', cutDay: 1 }]);
    expect(await s.cards.debtSummary()).toEqual(debt);
    expect(await s.summary.projection('2027-01-14')).toEqual(projection);

    const view = await card();
    expect(view.cutDay).toBe(28);
    expect(view.statement?.period).toEqual({ from: '2026-12-02', to: '2026-12-28', closed: false });
    now = at('2027-01-16');
    expect((await card()).statement?.period).toEqual({ from: '2026-12-29', to: '2027-01-28', closed: false });
  });

  it('antes de guardar dice el periodo nuevo, cuánto cambia el pago mínimo y qué cuotas de manejo se mueven', async () => {
    await cardWithPayments();
    const result = await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 28 }));
    if (!result.ok || !result.preview) throw new Error('Se esperaba una vista previa');
    const { before, after, minimumChange, movedFees } = result.preview;
    expect([before.from, before.to, before.dueDate]).toEqual(['2026-12-02', '2027-01-01', '2027-01-15']);
    expect([after.from, after.to, after.dueDate]).toEqual(['2026-12-02', '2026-12-28', '2027-01-15']);
    expect(BigInt(minimumChange)).toBe(BigInt(after.minimumPayment) - BigInt(before.minimumPayment));
    expect(movedFees[0]).toEqual({ month: '2027-01', from: '2027-01-15', to: '2027-02-15' });
    expect(movedFees.some((f) => f.month === '2026-12')).toBe(false);

    // Lo que dijo es lo que se ve después: el extracto del 15 de enero, ya cortado.
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    now = at('2026-12-29');
    expect((await card()).statement?.minimumPayment).toBe(after.minimumPayment);
  });

  it('mover el corte no crea ni quita cuotas de manejo: solo cambia cuándo se pagan', async () => {
    await cardWithPayments();
    const later = await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 28 }));
    if (!later.ok || !later.preview) throw new Error('Se esperaba una vista previa');
    expect(later.preview.feeImpact).toMatchObject({ lostCount: 0, changedCount: 0 });
    expect(later.preview.feeImpact.newCount).toBeUndefined();

    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    now = at('2026-12-17');
    const earlier = await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 10 }));
    if (!earlier.ok || !earlier.preview) throw new Error('Se esperaba una vista previa');
    expect(earlier.preview.feeImpact).toMatchObject({ lostCount: 0, changedCount: 0 });
    expect(earlier.preview.feeImpact.newCount).toBeUndefined();
  });

  it('la primera cuota sugerida usa el corte que regía en la fecha de la compra, igual que las cuotas', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    const view = await card();
    // Compra del 30 de noviembre: entra en el corte viejo del 1 de diciembre, que se paga el 15 de diciembre.
    expect(s.cards.suggestFirstDueDate(view, '2026-11-30')).toBe('2026-12-15');
    expect(s.cards.suggestFirstDueDate(view, '2026-12-20')).toBe('2027-01-15');
    expect(s.cards.suggestFirstDueDate(view, '2026-12-29')).toBe('2027-02-15');
    // Y aceptar la sugerencia la guarda como sugerida (sigue el día de pago de la tarjeta).
    await s.cards.addPurchase({ cardId, description: 'Audífonos', amount: '90000', installments: 1, purchaseDate: '2026-11-30', firstDueDate: '2026-12-15' });
    expect((await card()).purchases.find((p) => p.description === 'Audífonos')?.dueDayAnchor).toBe(15);
  });

  it('si ya no quedan pagos, cambiar el corte otra vez borra el historial: no hay nada que proteger', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    for (let i = 0; i < 3; i++) expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 20 }))).toEqual({ ok: true });
    const row = (await db.getAll('creditCards'))[0]!;
    expect(row.cutDay).toBe(20);
    expect(row.cutHistory).toBeUndefined();
  });

  it('sin cambio de corte, o sin pagos, no hay nada que confirmar aquí', async () => {
    expect(await s.cards.createCard(cardInput())).toEqual({ ok: true });
    cardId = (await s.cards.list())[0]!.id;
    expect(await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true, preview: null });
    await s.cards.addPurchase({ cardId, description: 'Televisor', amount: '1200000', installments: 6, purchaseDate: '2026-09-05', firstDueDate: '2026-10-15' });
    await payOn('2026-10-15');
    expect(await s.cards.cutChangePreview(cardId, cardInput({ name: 'Otra' }))).toEqual({ ok: true, preview: null });
  });

  it('cambiar dos veces el mismo día deja un solo cambio; otro día suma uno más', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 27 }))).toEqual({ ok: true });
    expect((await db.getAll('creditCards'))[0]!.cutHistory).toEqual([{ until: '2026-12-15', cutDay: 1 }]);
    now = at('2027-02-01');
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    expect((await db.getAll('creditCards'))[0]!.cutHistory).toEqual([
      { until: '2026-12-15', cutDay: 1 },
      { until: '2027-01-31', cutDay: 27 },
    ]);
  });

  it('quitar el corte o ponerle uno a una tarjeta sin corte sigue sin poderse con pagos', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: undefined }))).toEqual({ ok: false, error: CUT_REMOVAL_LOCKED });
    expect(await s.cards.cutChangePreview(cardId, cardInput({ cutDay: undefined }))).toEqual({ ok: false, error: CUT_REMOVAL_LOCKED });

    expect(await s.cards.createCard(cardInput({ name: 'Sin corte', cutDay: undefined }))).toEqual({ ok: true });
    const other = (await s.cards.list()).find((c) => c.name === 'Sin corte')!.id;
    await s.cards.addPurchase({ cardId: other, description: 'Libro', amount: '90000', installments: 1, purchaseDate: '2026-12-01', firstDueDate: '2027-01-15' });
    expect(await s.cards.payCard(other, { paymentId: 'pago-libro', amount: '1000', paidOn: '2026-12-16', fromAccountId: accountId })).toEqual({ ok: true });
    expect(await s.cards.updateCard(other, cardInput({ name: 'Sin corte', cutDay: 28 }))).toEqual({ ok: false, error: CUT_LOCKED });
  });

  it('no deja poner como día de pago un corte anterior', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28, dueDay: 1 }))).toEqual({ ok: false, error: 'Un día de corte anterior (1) no puede ser el día de pago.' });
  });

  it('si con el corte nuevo un pago ya no cuadra, no guarda y dice desde qué pago deshacer', async () => {
    await cardWithPayments();
    await payOn('2027-01-02');
    now = at('2026-12-20'); // El reloj del teléfono quedó atrás: el cambio tocaría un extracto ya pagado.
    const error = 'Con el corte nuevo, el pago del 2 ene 2027 ya no cuadra. Para cambiarlo, primero deshaz los pagos hasta ese con «Deshacer último pago de la tarjeta».';
    expect(await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 10 }))).toEqual({ ok: false, error });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 10 }))).toEqual({ ok: false, error });
    expect((await db.getAll('creditCards'))[0]!.cutDay).toBe(1);
  });
});

describe('tarjeta guardada con historial del corte', () => {
  const props = { id: 'c1', name: 'Visa', dueDay: 15, cutDay: 28, paymentAccountId: 'a1', fee: { kind: 'NONE' as const }, feeStartMonth: '2026-03' };

  it('ida y vuelta con historial', () => {
    const c = CreditCard.create({ ...props, cutHistory: [{ until: new Date('2026-12-15T00:00:00Z'), cutDay: 1 }] });
    const row = toStoredCreditCard(c);
    expect(row.cutHistory).toEqual([{ until: '2026-12-15', cutDay: 1 }]);
    expect(toCreditCard(row).cutHistory).toEqual(c.cutHistory);
  });

  it('sin historial no escribe el campo, y una fila sin él se lee sin historial', () => {
    const row = toStoredCreditCard(CreditCard.create(props));
    expect('cutHistory' in row).toBe(false);
    expect(toCreditCard(row).cutHistory).toEqual([]);
  });
});

describe('con el cambio de corte con pagos apagado (versión que sale primero)', () => {
  const off = () => createServices({ db, now: () => now, newId: () => `id-${++seq}`, cutChangeWithPayments: false });

  it('cambiar o quitar el corte de una tarjeta con pagos se niega como siempre, y no hay nada que confirmar', async () => {
    await cardWithPayments();
    s = off();
    expect(await s.cards.cutChangePreview(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true, preview: null });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: false, error: CUT_LOCKED });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: undefined }))).toEqual({ ok: false, error: CUT_LOCKED });
    expect((await db.getAll('creditCards'))[0]!.cutDay).toBe(1);
  });

  it('una tarjeta que ya trae historial (de la versión con el cambio) se lee, se conserva al editarla y va en la copia', async () => {
    await cardWithPayments();
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }))).toEqual({ ok: true });
    const debt = await s.cards.debtSummary();
    s = off();
    expect(await s.cards.debtSummary()).toEqual(debt);
    expect((await card()).statement?.period).toEqual({ from: '2026-12-02', to: '2026-12-28', closed: false });
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 28, name: 'Visa Hogar' }))).toEqual({ ok: true });
    expect((await db.getAll('creditCards'))[0]!.cutHistory).toEqual([{ until: '2026-12-15', cutDay: 1 }]);
    expect(await s.cards.updateCard(cardId, cardInput({ cutDay: 1, name: 'Visa Hogar' }))).toEqual({ ok: false, error: CUT_LOCKED });
    const { text, problem } = await s.backup.create();
    expect(problem).toBeNull();
    const backup = JSON.parse(text);
    expect(backup.version).toBe(8);
    expect(backup.creditCards[0].cutHistory).toEqual([{ until: '2026-12-15', cutDay: 1 }]);
  });

  it('sin opción, la app usa el interruptor', async () => {
    await cardWithPayments();
    s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
    const result = await s.cards.updateCard(cardId, cardInput({ cutDay: 28 }));
    expect(result).toEqual(CUT_CHANGE_WITH_PAYMENTS ? { ok: true } : { ok: false, error: CUT_LOCKED });
  });
});
