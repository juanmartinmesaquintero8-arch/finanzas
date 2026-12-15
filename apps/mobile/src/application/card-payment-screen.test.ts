import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { createServices, type AppServices } from './create-services';

// Lo que la pantalla «Pagar tarjeta» necesita del servicio: atajos, desglose completo, estado de la lista y la garantía
// de que lo que se confirma es exactamente lo que se mostró.

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let accountId = '';
let now = new Date('2026-03-10T15:00:00Z');

const APRIL_15 = new Date('2026-04-15T17:00:00Z');
const MAY_10 = new Date('2026-05-10T17:00:00Z');
const APRIL_10 = new Date('2026-04-10T17:00:00Z');
const OTHER_VALUES = 'Ya registraste un pago con otros valores. Cierra el formulario y revisa el historial de la tarjeta.';
const CARD_CHANGED = 'La tarjeta cambió mientras registrabas el pago. Revisa el desglose e inténtalo de nuevo.';

beforeEach(async () => {
  now = new Date('2026-03-10T15:00:00Z');
  dbName = `card-screen-${Math.random()}`;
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

/** Visa 2 % MV, pago el 15. «Nevera» 1.200.000 a 12 cuotas: la 1 vale 100.000 + 24.000 el 15 de abril. */
async function setup(over: Record<string, unknown> = {}) {
  await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2', ...over });
  const cardId = (await s.cards.list())[0]!.id;
  await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', category: 'Hogar' });
  const purchaseId = (await db.getAll('cardPurchases'))[0]!.id;
  now = APRIL_15;
  return { cardId, purchaseId };
}

async function addSofa(cardId: string) {
  const at = now;
  now = new Date('2026-03-10T15:00:00Z');
  await s.cards.addPurchase({ cardId, description: 'Sofá', amount: '600000', installments: 6, purchaseDate: '2026-03-05', firstDueDate: '2026-04-15', withoutInterest: true });
  now = at;
  return (await db.getAll('cardPurchases')).find((p) => p.description === 'Sofá')!.id;
}

const pay = (over: Record<string, unknown> = {}) => ({ amount: '50000', paidOn: '2026-04-15', fromAccountId: accountId, ...over });
const cardView = async () => (await s.cards.list())[0]!;

describe('atajos del formulario', () => {
  it('el pago mínimo es lo del periodo y el total el máximo, al día del pago', async () => {
    const { cardId } = await setup();
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-15')).toEqual({ ok: true, thisMonth: '124000', max: '1224000' });
  });

  it('con algo vencido, el pago mínimo suma lo vencido y lo del periodo', async () => {
    const { cardId } = await setup();
    now = MAY_10;
    // Vencida la 1 (124.000) y del periodo la 2 (100.000 + 22.000). El máximo ya suma el interés facturado de la 2.
    expect(await s.cards.paymentShortcuts(cardId, '2026-05-10')).toEqual({ ok: true, thisMonth: '246000', max: '1246000' });
  });

  it('en cada día elegido los dos valores se pueden pagar, y un peso más que el total no', async () => {
    const { cardId } = await setup();
    await addSofa(cardId);
    now = MAY_10;
    for (const paidOn of ['2026-03-10', '2026-04-15', '2026-04-16', '2026-05-10']) {
      const limits = await s.cards.paymentShortcuts(cardId, paidOn);
      if (!limits.ok) throw new Error(limits.error);
      const result = async (amount: string) => (await s.cards.previewCardPayment(cardId, pay({ amount, paidOn }))).ok;
      if (limits.thisMonth !== '0') expect(await result(limits.thisMonth), paidOn).toBe(true);
      expect(await result(limits.max), paidOn).toBe(true);
      expect(await result((BigInt(limits.max) + 1n).toString()), paidOn).toBe(false);
    }
  });

  it('una fecha imposible devuelve el mensaje del servicio', async () => {
    const { cardId } = await setup();
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-16')).toEqual({ ok: false, error: 'La fecha del pago no puede ser futura.' });
  });

  it('un fallo al leer dice que se puede reintentar; una fecha que no se permite no', async () => {
    const { cardId } = await setup();
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-16')).not.toHaveProperty('retry');
    db.close();
    expect(await s.cards.paymentShortcuts(cardId, '2026-04-15')).toEqual({ ok: false, error: 'Ocurrió un error inesperado. Intenta de nuevo.', retry: true });
  });
});

describe('desglose para la pantalla', () => {
  it('pago exacto: nada pendiente, sin plata de más', async () => {
    const { cardId } = await setup();
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '124000' }));
    expect(result.ok && result.preview).toMatchObject({ pending: '0', purchases: [{ advanceCapital: '0', advanceDueDates: [], extra: '0', lowered: null }] });
  });

  it('pago parcial con algo vencido: dice cuánto queda pendiente', async () => {
    const { cardId } = await setup();
    now = MAY_10;
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '100000', paidOn: '2026-05-10' }));
    expect(result.ok && result.preview.pending).toBe('24000');
  });

  it('plata de más: el pago siguiente de cada compra, con su fecha, y lo demás baja las cuotas de la más antigua', async () => {
    const { cardId, purchaseId } = await setup();
    const sofaId = await addSofa(cardId);
    // Se deben 224.000 (124.000 de la Nevera y 100.000 del Sofá); 200.000 van al pago de mayo de las dos y los otros
    // 200.000 bajan las 10 cuotas que siguen de la Nevera (la más antigua) de 100.000 a 80.000.
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '624000' }));
    expect(result.ok && result.preview).toMatchObject({
      purchases: [
        { purchaseId, interest: '24000', capital: '100000', advanceCapital: '100000', advanceDueDates: ['2026-05-15'], extra: '200000', lowered: { count: 10, amount: '80000' }, paidOff: false },
        { purchaseId: sofaId, interest: '0', capital: '100000', advanceCapital: '100000', advanceDueDates: ['2026-05-15'], extra: '0', lowered: null, paidOff: false },
      ],
    });
  });
});

describe('lo confirmado es lo mostrado', () => {
  it('con la firma del desglose se guarda; si la tarjeta cambió entre medias, se rechaza sin escribir', async () => {
    const { cardId } = await setup();
    const shown = await s.cards.previewCardPayment(cardId, pay({ amount: '624000' }));
    if (!shown.ok) throw new Error(shown.error);
    await addSofa(cardId);
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '624000' }), paymentId: 'pago-1', expected: shown.preview.signature })).toEqual({ ok: false, error: CARD_CHANGED });
    expect(await db.getAll('cardPayments')).toEqual([]);

    const again = await s.cards.previewCardPayment(cardId, pay({ amount: '624000' }));
    if (!again.ok) throw new Error(again.error);
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '624000' }), paymentId: 'pago-1', expected: again.preview.signature })).toEqual({ ok: true });
  });
});

describe('la lista con pagos nuevos', () => {
  it('sin pagos nuevos: nada vencido, sin último pago, las cuotas como antes', async () => {
    await setup();
    const card = await cardView();
    expect(card.overdue).toBe('0');
    expect(card.lastCardPayment).toBeNull();
    expect(card.purchases[0]).toMatchObject({ paidCount: 0, installmentCount: 12, next: { number: 1, dueDate: '2026-04-15', capital: '100000' }, interestOwed: '24000', interestOverdue: '0' });
  });

  it('lo vencido se suma al día de hoy', async () => {
    await setup();
    now = MAY_10;
    expect((await cardView()).overdue).toBe('124000');
  });

  it('un pago parcial deja la próxima cuota con lo que falta y guarda el último pago', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, { ...pay(), paymentId: 'pago-1' })).toEqual({ ok: true });
    const card = await cardView();
    expect(card.lastCardPayment).toEqual({ id: 'pago-1', total: '50000', paidOn: '2026-04-15' });
    expect(card.purchases[0]!.interestOwed).toBe('0');
    expect(card.purchases[0]!.next).toEqual({ number: 1, dueDate: '2026-04-15', capital: '74000' });
  });

  it('con la cuota 2 adelantada y las demás bajadas, la próxima es la 3 con su capital nuevo, aunque la 2 aún vaya a tener intereses', async () => {
    const { cardId } = await setup();
    // 124.000 de la 1, 100.000 a la 2 y 100.000 bajan las 10 que siguen de 100.000 a 90.000.
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '324000' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    expect((await cardView()).purchases[0]).toMatchObject({ paidCount: 2, installmentCount: 12, next: { number: 3, dueDate: '2026-06-15', capital: '90000' } });
  });

  it('con media cuota adelantada, la próxima es esa cuota y solo lo que falta de su capital', async () => {
    const { cardId } = await setup();
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '174000' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    expect((await cardView()).purchases[0]).toMatchObject({ paidCount: 1, installmentCount: 12, next: { number: 2, dueDate: '2026-05-15', capital: '50000' } });
  });

  it('sin capital por pagar pero con interés ya fijado, dice cuánto interés falta', async () => {
    // $5 a 6 cuotas al 10 % MV: todo el capital va en la cuota 1 y las demás solo pueden generar interés.
    await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '10' });
    const cardId = (await cardView()).id;
    expect(await s.cards.addPurchase({ cardId, description: 'Chicle', amount: '5', installments: 6, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15' })).toEqual({ ok: true });
    expect((await cardView()).purchases[0]).toMatchObject({ paidCount: 0, next: { number: 1 } });
    now = APRIL_15;
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '1' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    now = new Date('2026-09-20T17:00:00Z');
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '9', paidOn: '2026-09-20' }), paymentId: 'pago-2' })).toEqual({ ok: true });
    expect((await cardView()).purchases[0]).toMatchObject({ paidCount: 6, installmentCount: 6, next: null, interestOwed: '1', commissionOwed: '0' });
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '1', paidOn: '2026-09-20' }), paymentId: 'pago-3' })).toEqual({ ok: true });
    expect((await cardView()).purchases[0]).toMatchObject({ next: null, interestOwed: '0', commissionOwed: '0' });
  });

  it('con varias compras, cada una trae solo su propio interés ya fijado, facturado o no', async () => {
    const { cardId } = await setup();
    await addSofa(cardId);
    now = new Date('2026-03-10T15:00:00Z');
    expect(await s.cards.addPurchase({ cardId, description: 'Silla', amount: '300000', installments: 3, purchaseDate: '2026-03-05', firstDueDate: '2026-04-15' })).toEqual({ ok: true });
    expect(await s.cards.addPurchase({ cardId, description: 'Mesa', amount: '500000', installments: 5, purchaseDate: '2026-03-05', firstDueDate: '2026-06-15' })).toEqual({ ok: true });
    now = MAY_10;
    const interest = Object.fromEntries((await cardView()).purchases.map((p) => [p.description, p.interestOwed]));
    // Nevera 24.000 + 22.000 y Silla 6.000 + 4.000 (cuotas 1 y 2); Mesa 10.000, aún sin facturar; Sofá no cobra intereses.
    expect(interest).toEqual({ Nevera: '46000', Silla: '10000', Mesa: '10000', Sofá: '0' });
    // De eso, vencido solo el de la cuota 1, del 15 de abril.
    const overdue = Object.fromEntries((await cardView()).purchases.map((p) => [p.description, p.interestOverdue]));
    expect(overdue).toEqual({ Nevera: '24000', Silla: '6000', Mesa: '0', Sofá: '0' });
  });

  it('el interés de una cuota está vencido desde el día después de su fecha', async () => {
    await setup();
    expect((await cardView()).purchases[0]!.interestOverdue).toBe('0');
    now = new Date('2026-04-16T17:00:00Z');
    expect((await cardView()).purchases[0]!.interestOverdue).toBe('24000');
  });

  it('un pago viejo que terminaba antes sigue reduciendo las cuotas que se ven', async () => {
    const { cardId, purchaseId } = await setup();
    await db.put('cardPayments', {
      id: 'viejo-1',
      cardId,
      seq: 1,
      paidOn: '2026-04-15T00:00:00.000Z',
      fromAccountId: accountId,
      total: '324000',
      currency: 'COP',
      extraMode: 'SHORTEN',
      allocations: [
        { kind: 'INSTALLMENT', purchaseId, number: 1, interest: '24000', capital: '100000' },
        { kind: 'EXTRA', purchaseId, capital: '200000' },
      ],
      transactionIds: [],
    });
    const card = await cardView();
    expect(card.lastCardPayment).toEqual({ id: 'viejo-1', total: '324000', paidOn: '2026-04-15' });
    expect(card.purchases[0]).toMatchObject({ paidCount: 1, installmentCount: 10 });
  });
});

describe('manejo pagado con «Pagar tarjeta»', () => {
  it('un manejo pagado del todo deja de estar pendiente; uno pagado en parte muestra lo que falta', async () => {
    const { cardId } = await setup({ feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    const before = (await cardView()).pendingFees;
    expect(before[0]).toMatchObject({ month: '2026-03', amount: '18000' });
    // En la misma fecha el manejo va primero: 10.000 quedan en él.
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '10000' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    expect((await cardView()).pendingFees[0]).toMatchObject({ month: '2026-03', amount: '8000' });
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '8000' }), paymentId: 'pago-2' })).toEqual({ ok: true });
    expect((await cardView()).pendingFees.map((f) => f.month)).not.toContain('2026-03');
  });
});

describe('lo que queda por pagar después del pago', () => {
  it('A: debe 124.000 que vencen el 15 y paga 50.000 el 10: faltan 74.000 que vencen el 15', async () => {
    const { cardId } = await setup();
    now = APRIL_10;
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '50000', paidOn: '2026-04-10' }));
    expect(result.ok && { pending: result.preview.pending, dueSoon: result.preview.dueSoon }).toEqual({ pending: '0', dueSoon: { amount: '74000', dueDate: '2026-04-15' } });
  });

  it('B: 124.000 vencidos y 122.000 que vencen el 15; paga 100.000: quedan 24.000 vencidos y faltan 122.000', async () => {
    const { cardId } = await setup();
    now = MAY_10;
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '100000', paidOn: '2026-05-10' }));
    expect(result.ok && { pending: result.preview.pending, dueSoon: result.preview.dueSoon }).toEqual({ pending: '24000', dueSoon: { amount: '122000', dueDate: '2026-05-15' } });
  });

  it('pago exacto: no queda nada', async () => {
    const { cardId } = await setup();
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '124000' }));
    expect(result.ok && { pending: result.preview.pending, dueSoon: result.preview.dueSoon }).toEqual({ pending: '0', dueSoon: null });
  });

  it('marca la compra que queda pagada', async () => {
    const { cardId } = await setup();
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '1224000' }));
    expect(result.ok && result.preview.purchases.map((p) => p.paidOff)).toEqual([true]);
    const partial = await s.cards.previewCardPayment(cardId, pay({ amount: '124000' }));
    expect(partial.ok && partial.preview.purchases.map((p) => p.paidOff)).toEqual([false]);
  });

  it('pagar todo con un interés ya fijado que aún no se factura deja la compra pagada', async () => {
    // Sin corte, el interés de la cuota 1 se fija el día de la compra, pero se factura en mayo: no es «de este mes».
    await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2' });
    const cardId = (await cardView()).id;
    expect(await s.cards.addPurchase({ cardId, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-05-15' })).toEqual({ ok: true });
    expect(await s.cards.paymentShortcuts(cardId, '2026-03-10')).toEqual({ ok: true, thisMonth: '0', max: '1224000' });
    const all = await s.cards.previewCardPayment(cardId, pay({ amount: '1224000', paidOn: '2026-03-10' }));
    expect(all.ok && all.preview.purchases).toMatchObject([{ interest: '24000', paidOff: true }]);
    const almost = await s.cards.previewCardPayment(cardId, pay({ amount: '1223999', paidOn: '2026-03-10' }));
    expect(almost.ok && almost.preview.purchases).toMatchObject([{ paidOff: false }]);
  });

  it('una compra que vale menos pesos que cuotas no queda pagada si aún debe interés', async () => {
    // $5 a 6 cuotas al 10 % MV: la cuota 6 no tiene capital, pero con un pago parcial de por medio sí genera $1 de interés.
    await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '10' });
    const cardId = (await cardView()).id;
    expect(await s.cards.addPurchase({ cardId, description: 'Chicle', amount: '5', installments: 6, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15' })).toEqual({ ok: true });
    now = APRIL_15;
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '1' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    now = new Date('2026-09-20T17:00:00Z');
    expect(await s.cards.paymentShortcuts(cardId, '2026-09-20')).toEqual({ ok: true, thisMonth: '10', max: '10' });
    const almost = await s.cards.previewCardPayment(cardId, pay({ amount: '9', paidOn: '2026-09-20' }));
    expect(almost.ok && almost.preview.purchases).toMatchObject([{ capital: '5', interest: '4', paidOff: false }]);
    const all = await s.cards.previewCardPayment(cardId, pay({ amount: '10', paidOn: '2026-09-20' }));
    expect(all.ok && all.preview.purchases).toMatchObject([{ capital: '5', interest: '5', paidOff: true }]);
  });
});

describe('el mismo pago con otros valores', () => {
  it('repetir el pago con la misma firma no hace nada más; con otra firma o monto avisa sin guardar', async () => {
    const { cardId } = await setup();
    const shown = await s.cards.previewCardPayment(cardId, pay({ amount: '124000' }));
    if (!shown.ok) throw new Error(shown.error);
    const first = { ...pay({ amount: '124000' }), paymentId: 'pago-1', expected: shown.preview.signature };
    expect(await s.cards.payCard(cardId, first)).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, first)).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, { ...first, amount: '100000', expected: 'otra' })).toEqual({ ok: false, error: OTHER_VALUES });
    expect(await s.cards.payCard(cardId, { ...first, amount: '100000', expected: undefined })).toEqual({ ok: false, error: OTHER_VALUES });
    expect(await db.count('cardPayments')).toBe(1);
  });

  it('con otra cuenta también avisa: no guarda otro pago ni deja creer que salió de esa cuenta', async () => {
    const { cardId } = await setup();
    await s.accounts.create({ name: 'Nu', type: 'DIGITAL', initialBalance: '500000' });
    const other = (await s.accounts.list()).find((a) => a.name === 'Nu')!.id;
    // Dos pagos parciales iguales a la misma cuota tienen la misma firma: solo la cuenta los distingue.
    const shown = await s.cards.previewCardPayment(cardId, pay());
    if (!shown.ok) throw new Error(shown.error);
    const first = { ...pay(), paymentId: 'pago-1', expected: shown.preview.signature };
    expect(await s.cards.payCard(cardId, first)).toEqual({ ok: true });
    const saved = { payments: await db.getAll('cardPayments'), transactions: await db.getAll('transactions') };
    expect(await s.cards.payCard(cardId, { ...first, fromAccountId: other })).toEqual({ ok: false, error: OTHER_VALUES });
    expect({ payments: await db.getAll('cardPayments'), transactions: await db.getAll('transactions') }).toEqual(saved);
    expect(await s.cards.payCard(cardId, first)).toEqual({ ok: true });
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'pago-1' })).toEqual({ ok: true });
    expect(await db.count('cardPayments')).toBe(0);
  });
});

describe('borrar una compra que recibió plata de un pago nuevo', () => {
  it('la deuda, lo vencido y los atajos se calculan sin fallar, y deshacer el pago devuelve los saldos', async () => {
    const { cardId, purchaseId } = await setup();
    await addSofa(cardId);
    const balance = async () => (await s.summary.projection('2026-04-15')).netWorth.amount;
    const start = await balance();
    expect(await s.cards.payCard(cardId, { ...pay({ amount: '624000' }), paymentId: 'pago-1' })).toEqual({ ok: true });
    expect(await s.cards.removePurchase(purchaseId)).toEqual({ ok: true });

    const card = await cardView();
    expect(card.purchases.map((p) => p.description)).toEqual(['Sofá']);
    expect(card.overdue).toBe('0');
    // Al Sofá le tocaron su cuota 1 y el pago siguiente (la 2): 600.000 − 200.000. Lo de más fue a la Nevera.
    expect((await s.cards.debtSummary()).debt).toBe('400000');
    expect((await s.cards.paymentShortcuts(cardId, '2026-04-15')).ok).toBe(true);

    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'pago-1' })).toEqual({ ok: true });
    expect(await balance()).toBe(start);
    expect((await s.cards.debtSummary()).debt).toBe('600000');
    expect((await cardView()).lastCardPayment).toBeNull();
  });
});

describe('se puede pagar la tarjeta', () => {
  it('solo un manejo que vence después de la próxima fecha de pago: no hay nada que pagar todavía', async () => {
    // Hoy 10 de marzo, día de pago 15: el manejo de marzo vence el 15 de abril.
    await s.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'FIXED_MONTHLY', feeAmount: '18000', rateBasis: 'MV', rateText: '2' });
    const card = await cardView();
    expect(card.pendingFees.map((f) => f.dueDate)).toEqual(['2026-04-15']);
    expect(card.payable).toBe(false);
  });

  it('con deuda sí se puede pagar', async () => {
    await setup();
    expect((await cardView()).payable).toBe(true);
  });
});
