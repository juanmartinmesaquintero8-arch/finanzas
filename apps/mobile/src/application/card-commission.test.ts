import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { formatMoneyCompact, purchaseSummary } from '@finanzas/ui';
import { previewPurchase } from './card-service';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let seq = 0;
let accountId = '';
let cardId = '';
let now = new Date('2026-11-03T15:00:00Z');

/** 1 de diciembre: el corte del 28 de noviembre ya pasó y la primera cuota vence el 18. */
const DEC_1 = new Date('2026-12-01T17:00:00Z');
const JAN_5 = new Date('2027-01-05T17:00:00Z');

const LOCKED = 'Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría.';
const INTEREST = 'Intereses y manejo';
const OWED = 'Esta compra tiene comisión pendiente: págala con «Pagar tarjeta».';

beforeEach(async () => {
  now = new Date('2026-11-03T15:00:00Z');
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
    const lines = (text: string) => proj.commitments.filter((c) => c.description === text);
    // La comisión sale exactamente una vez, en su propia línea: la cuota 1 sigue valiendo solo su capital.
    expect(proj.commitments.filter((c) => c.description.includes('comisión'))).toHaveLength(1);
    expect(lines('Avance a cuenta (comisión)')).toMatchObject([{ date: '2026-12-18', amount: { amount: '5000' } }]);
    expect(lines('Avance a cuenta (cuota 1/8)')).toMatchObject([{ date: '2026-12-18', amount: { amount: '125000' } }]);
    expect(proj.commitments).toHaveLength(2);
  });

  it('comisión mayor que el monto: error en palabras simples y nada guardado', async () => {
    const result = await s.cards.addPurchase(advance({ amount: '100000', commission: '100001' }));
    expect(result).toEqual({ ok: false, error: 'La comisión no puede ser mayor que el monto de la compra' });
    expect(await db.getAll('cardPurchases')).toHaveLength(0);
  });

  it.each([
    ['negativa', '-1', 'La comisión no puede ser negativa'],
    ['no numérica', 'abc', 'La comisión debe ser un número entero: abc'],
    ['vacía', '', 'La comisión debe ser un número entero: '],
    ['fuera de 64 bits', '9223372036854775808', 'La comisión es demasiado grande.'],
  ])('comisión %s: el mensaje habla de la comisión y no se guarda nada', async (_, commission, error) => {
    expect(await s.cards.addPurchase(advance({ commission }))).toEqual({ ok: false, error });
    expect(await db.getAll('cardPurchases')).toHaveLength(0);
  });

  it('un monto no numérico sigue hablando del monto', async () => {
    expect(await s.cards.addPurchase(advance({ amount: 'abc' }))).toEqual({ ok: false, error: 'El monto debe ser un número entero: abc' });
  });

  it('comisión igual al monto: se permite', async () => {
    expect(await s.cards.addPurchase(advance({ commission: '1000000' }))).toEqual({ ok: true });
    expect((await stored()).commission).toBe('1000000');
  });

  it('el tope de 64 bits cuenta el total más la comisión', async () => {
    // 2^62 + 2^62 se pasa por 1 del máximo (2^63 − 1).
    const huge = advance({ amount: '4611686018427387904', installments: 1 });
    expect(await s.cards.addPurchase({ ...huge, commission: '4611686018427387904' })).toEqual({ ok: false, error: 'El monto es demasiado grande.' });
    expect(await db.getAll('cardPurchases')).toHaveLength(0);
    expect(await s.cards.addPurchase({ ...huge, commission: '4611686018427387903' })).toEqual({ ok: true });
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

  it('sin pagos, bajar el monto por debajo de la comisión conservada se rechaza y no escribe nada', async () => {
    const id = await seeded();
    const before = await db.getAll('cardPurchases');
    expect(await s.cards.updatePurchase(id, advance({ commission: undefined, amount: '4000', description: 'No debe guardarse' }))).toEqual({
      ok: false,
      error: 'La comisión no puede ser mayor que el monto de la compra',
    });
    expect(await db.getAll('cardPurchases')).toEqual(before);
  });

  it('con pagos, una comisión no numérica también da el mensaje de la comisión', async () => {
    const id = await seeded();
    await seedPayment(id);
    expect(await s.cards.updatePurchase(id, advance({ commission: 'abc' }))).toEqual({ ok: false, error: 'La comisión debe ser un número entero: abc' });
    expect((await stored()).commission).toBe('5000');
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

describe('vista previa de una compra', () => {
  const NU = { id: 'nu', dueDay: 18, cutDay: 28, monthlyRatePpm: 0 };
  const previewOf = (card: Parameters<typeof previewPurchase>[0], over: Record<string, unknown> = {}) => {
    const result = previewPurchase(card, advance(over));
    if (!result.ok) throw new Error(result.error);
    return result.preview;
  };

  it('la comisión entra en el total, y es la misma que después se debe', async () => {
    const preview = previewOf(NU);
    expect(preview).toMatchObject({ commission: '5000', totalInterest: '0', totalToPay: '1005000' });
    expect(preview.installments.map((i) => i.capital)).toEqual(Array.from({ length: 8 }, () => '125000'));
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect(await s.cards.paymentShortcuts(cardId, '2026-11-03')).toMatchObject({ max: preview.totalToPay });
  });

  it('sin comisión, o en 0, es 0 y el total no cambia', () => {
    expect(previewOf(NU, { commission: undefined })).toMatchObject({ commission: '0', totalToPay: '1000000' });
    expect(previewOf(NU, { commission: '0' })).toMatchObject({ commission: '0', totalToPay: '1000000' });
  });

  it('con cuotas ya pagadas la comisión ya se pagó: no suma', () => {
    expect(previewOf(NU, { paidInstallments: 2 })).toMatchObject({ commission: '0', settledCommission: '5000', totalToPay: '750000' });
    expect(previewOf(NU, { paidInstallments: 8 })).toMatchObject({ commission: '0', settledCommission: '5000', totalToPay: '0' });
    expect(previewOf(NU, { paidInstallments: 2, commission: '0' })).toMatchObject({ settledCommission: '0' });
    expect(previewOf(NU)).toMatchObject({ commission: '5000', settledCommission: '0' });
  });

  it('el texto nunca dice un valor que no sea el de cada cuota, y el total es la suma de lo que se ve', () => {
    const pesos = (text: string | undefined) => BigInt((text ?? '').replace(/\D/g, '') || '0');
    for (const amount of ['100000', '100001', '999999', '1000000', '7', '71']) {
      for (const installments of [1, 2, 3, 7, 8, 36, 72]) {
        for (const monthlyRatePpm of [0, 20_000]) {
          for (const commission of ['0', '5']) {
            const preview = previewOf({ ...NU, monthlyRatePpm }, { amount, installments, commission });
            const text = purchaseSummary(preview, '2026-11-03');
            const uneven = text.match(/la primera de (\$[\d.]+) .* y (?:\d+|la última) de (\$[\d.]+) /);
            const same = text.match(/^Vas a pagar \d+ cuotas? de (\$[\d.]+)/);
            const said = preview.installments.map((_, i) => (uneven ? uneven[i === 0 ? 1 : 2] : same?.[1]));
            expect(said, text).toEqual(preview.installments.map((i) => formatMoneyCompact(i.capital)));
            const capital = said.reduce((sum, value) => sum + pesos(value), 0n);
            const extra = pesos(text.match(/Comisión: (\$[\d.]+) /)?.[1]) + pesos(text.match(/Intereses estimados: (\$[\d.]+),/)?.[1]);
            expect(pesos(text.match(/Total a pagar: (\$[\d.]+)$/)?.[1]), text).toBe(capital + extra);
          }
        }
      }
    }
  });
});

describe('la pantalla sabe qué compras ya no cambian', () => {
  const locked = async () => (await s.cards.list())[0]!.purchases[0]!.locked;

  it('con un pago de tarjeta, aunque solo cubra la comisión, y deja de estarlo al deshacerlo', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect(await locked()).toBe(false);
    expect(await s.cards.payCard(cardId, { amount: '1000', paidOn: '2026-11-03', fromAccountId: accountId, paymentId: 'pg1' })).toEqual({ ok: true });
    expect(await locked()).toBe(true);
    expect(await s.cards.undoLastCardPayment(cardId)).toEqual({ ok: true });
    expect(await locked()).toBe(false);
  });

  it('con cuotas ya pagadas al registrarla, o liquidada', async () => {
    expect(await s.cards.addPurchase(advance({ paidInstallments: 2 }))).toEqual({ ok: true });
    expect(await locked()).toBe(true);
    await s.cards.removePurchase((await stored()).id);
    expect(await s.cards.addPurchase(advance({ commission: undefined }))).toEqual({ ok: true });
    expect(await s.cards.settle((await stored()).id, { fromAccountId: accountId, paidOn: '2026-11-03' })).toEqual({ ok: true });
    expect(await locked()).toBe(true);
  });

  it('el pago de otra compra de la tarjeta no la bloquea', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect(await s.cards.addPurchase(advance({ description: 'Después', firstDueDate: '2027-01-18' }))).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, { amount: '1000', paidOn: '2026-11-03', fromAccountId: accountId, paymentId: 'pg1' })).toEqual({ ok: true });
    const byName = Object.fromEntries((await s.cards.list())[0]!.purchases.map((p) => [p.description, p.locked]));
    expect(byName).toEqual({ 'Avance a cuenta': true, Después: false });
  });

  it('un pago de la versión anterior que solo abonó plata de más también la bloquea', async () => {
    expect(await s.cards.addPurchase(advance({ commission: undefined }))).toEqual({ ok: true });
    const purchaseId = (await stored()).id;
    expect(await locked()).toBe(false);
    await db.put('cardPayments', {
      id: 'viejo-1',
      cardId,
      seq: 1,
      paidOn: '2026-11-03T00:00:00.000Z',
      fromAccountId: accountId,
      total: '200000',
      currency: 'COP',
      extraMode: 'SHORTEN',
      allocations: [{ kind: 'EXTRA', purchaseId, capital: '200000' }],
      transactionIds: [],
    });
    expect(await locked()).toBe(true);
    expect(await s.cards.updatePurchase(purchaseId, advance({ amount: '900000', commission: undefined }))).toEqual({ ok: false, error: LOCKED });
  });

  it('un pago que solo cubre el manejo no bloquea ninguna compra', async () => {
    const visaId = await cardWithFee();
    const visa = async () => (await s.cards.list()).find((c) => c.id === visaId)!;
    expect(await s.cards.payCard(visaId, pay({ amount: '18000' }))).toEqual({ ok: true });
    expect((await db.getAll('cardPayments')).flatMap((p) => p.allocations.map((a) => a.kind))).toEqual(['FEE']);
    expect((await visa()).purchases.map((p) => [p.description, p.locked])).toEqual([['Nevera', false], ['Sofá', false]]);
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

const pay = (over: Record<string, unknown> = {}) => ({ amount: '380000', paidOn: '2026-12-01', fromAccountId: accountId, paymentId: 'pg1', ...over });
const movements = async () => (await db.getAll('transactions')).filter((t) => t.id.startsWith('pt-')).sort((a, b) => a.id.localeCompare(b.id));
const rows = async () => (await movements()).map((t) => [t.id, t.description, t.amount, t.category]);
const sumOfMovements = async () => (await movements()).reduce((sum, t) => sum + BigInt(t.amount), 0n).toString();

/** Visa 2 % MV con manejo de 18.000 y dos compras: «Nevera» 12 × 100.000 con interés y «Sofá» 6 × 100.000 sin él. */
async function cardWithFee(commissions: { nevera?: string; sofa?: string } = {}) {
  expect(await s.cards.createCard({ name: 'Visa', dueDay: 18, cutDay: 28, paymentAccountId: accountId, feeKind: 'FIXED_MONTHLY', feeAmount: '18000', rateBasis: 'MV', rateText: '2' })).toEqual({ ok: true });
  const visaId = (await s.cards.list()).find((c) => c.name === 'Visa')!.id;
  const base = { cardId: visaId, category: 'Hogar', purchaseDate: '2026-11-03', firstDueDate: '2026-12-18' };
  expect(await s.cards.addPurchase({ ...base, description: 'Nevera', amount: '1200000', installments: 12, commission: commissions.nevera })).toEqual({ ok: true });
  expect(await s.cards.addPurchase({ ...base, description: 'Sofá', amount: '600000', installments: 6, withoutInterest: true, commission: commissions.sofa })).toEqual({ ok: true });
  now = DEC_1;
  return visaId;
}

describe('pagar sin comisión', () => {
  it('dos compras, manejo y adelanto: los movimientos, sus ids y su orden son los de siempre', async () => {
    const visaId = await cardWithFee();
    expect(await s.cards.payCard(visaId, pay({ amount: '492000' }))).toEqual({ ok: true });
    expect(await rows()).toEqual([
      ['pt-pg1-01', 'Nevera (pago de tarjeta)', '250000', 'Hogar'],
      ['pt-pg1-02', 'Intereses Nevera', '24000', INTEREST],
      ['pt-pg1-03', 'Sofá (pago de tarjeta)', '200000', 'Hogar'],
      ['pt-pg1-04', 'Manejo Visa (noviembre 2026)', '18000', INTEREST],
    ]);
    expect(await sumOfMovements()).toBe('492000');
  });
});

describe('pagar la tarjeta con comisión', () => {
  const CARD_CHANGED = 'La tarjeta cambió mientras registrabas el pago. Revisa el desglose e inténtalo de nuevo.';
  const shortcuts = (on = '2026-12-01') => s.cards.paymentShortcuts(cardId, on);
  const purchaseIdOf = async (description: string) => (await db.getAll('cardPurchases')).find((p) => p.description === description)!.id;

  /** El avance de 8 × 125.000 con comisión de 5.000, visto el 1 de diciembre. */
  async function advanceOnDec1() {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    now = DEC_1;
    return (await stored()).id;
  }

  it('atajos el 1 dic: lo de este mes 130.000 y todo 1.005.000', async () => {
    await advanceOnDec1();
    expect(await shortcuts()).toEqual({ ok: true, thisMonth: '130000', max: '1005000' });
  });

  it('paga 380.000 sin elegir nada: capital 375.000 (lo del mes, el pago siguiente y lo que baja las cuotas) y comisión 5.000 en «Intereses y manejo»', async () => {
    await advanceOnDec1();
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    expect(await rows()).toEqual([
      ['pt-pg1-01', 'Avance a cuenta (pago de tarjeta)', '375000', null],
      ['pt-pg1-02', 'Avance a cuenta (comisión)', '5000', INTEREST],
    ]);
    expect(await sumOfMovements()).toBe('380000');
    const [payment] = await db.getAll('cardPayments');
    expect(payment).toMatchObject({ extraMode: 'LOWER', transactionIds: ['pt-pg1-01', 'pt-pg1-02'] });
  });

  it('el desglose muestra el pago siguiente y lo que baja las cuotas sin preguntar, y su firma incluye la comisión', async () => {
    const id = await advanceOnDec1();
    const result = await s.cards.previewCardPayment(cardId, pay());
    // 125.000 al 18 ene y 125.000 bajan las 6 que siguen: 625.000 en 6, la mayor de 104.167.
    expect(result.ok && result.preview).toMatchObject({
      purchases: [
        { purchaseId: id, commission: '5000', interest: '0', capital: '125000', advanceCapital: '125000', advanceDueDates: ['2027-01-18'], extra: '125000', lowered: { count: 6, amount: '104167' }, paidOff: false },
      ],
      signature: `380000|2026-12-01|C:${id}:5000|I:${id}:1:0:125000|I:${id}:2:0:125000|E:${id}:125000`,
    });
  });

  it('comisión pagada en parte: un solo movimiento por lo pagado, y el resto se paga después', async () => {
    await advanceOnDec1();
    expect(await s.cards.payCard(cardId, pay({ amount: '3000' }))).toEqual({ ok: true });
    expect(await rows()).toEqual([['pt-pg1-01', 'Avance a cuenta (comisión)', '3000', INTEREST]]);
    expect(await shortcuts()).toEqual({ ok: true, thisMonth: '127000', max: '1002000' });
    expect(await s.cards.payCard(cardId, pay({ amount: '127000', paymentId: 'pg2' }))).toEqual({ ok: true });
    expect((await rows()).slice(1)).toEqual([
      ['pt-pg2-01', 'Avance a cuenta (pago de tarjeta)', '125000', null],
      ['pt-pg2-02', 'Avance a cuenta (comisión)', '2000', INTEREST],
    ]);
  });

  it('comisión aún no facturada: se paga antes que el adelanto y también crea su movimiento', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect(await shortcuts('2026-11-03')).toEqual({ ok: true, thisMonth: '0', max: '1005000' });
    expect(await s.cards.payCard(cardId, pay({ amount: '10000', paidOn: '2026-11-03' }))).toEqual({ ok: true });
    expect(await rows()).toEqual([
      ['pt-pg1-01', 'Avance a cuenta (pago de tarjeta)', '5000', null],
      ['pt-pg1-02', 'Avance a cuenta (comisión)', '5000', INTEREST],
    ]);
    expect(await commissionCommitments()).toHaveLength(0);
  });

  it('por cada compra: capital con adelanto, interés y comisión; al final el manejo', async () => {
    const visaId = await cardWithFee({ nevera: '5000', sofa: '7000' });
    expect(await s.cards.payCard(visaId, pay({ amount: '504000' }))).toEqual({ ok: true });
    const list = await rows();
    const of = (name: string) => list.filter((r) => String(r[1]).includes(name)).map((r) => r.slice(1));
    expect(of('Nevera')).toEqual([
      ['Nevera (pago de tarjeta)', '250000', 'Hogar'],
      ['Intereses Nevera', '24000', INTEREST],
      ['Nevera (comisión)', '5000', INTEREST],
    ]);
    expect(of('Sofá')).toEqual([
      ['Sofá (pago de tarjeta)', '200000', 'Hogar'],
      ['Sofá (comisión)', '7000', INTEREST],
    ]);
    expect(list.map((r) => r[0])).toEqual(['pt-pg1-01', 'pt-pg1-02', 'pt-pg1-03', 'pt-pg1-04', 'pt-pg1-05', 'pt-pg1-06']);
    expect(list[5]!.slice(1)).toEqual(['Manejo Visa (noviembre 2026)', '18000', INTEREST]);
  });

  it('con manejo, dos compras y adelanto, los movimientos suman exactamente cualquier pago', async () => {
    const visaId = await cardWithFee({ nevera: '5000', sofa: '7000' });
    const limits = await s.cards.paymentShortcuts(visaId, '2026-12-01');
    if (!limits.ok) throw new Error(limits.error);
    expect(limits).toMatchObject({ thisMonth: '254000', max: '1854000' });
    // Cortes a mitad de cada parte: manejo, comisiones, interés, capital, adelanto y todo.
    const amounts = ['1', '18000', '18001', '23000', '26500', '30000', '30001', '53999', '54000', '154001', '254000', '254001', '504000', '1853999', limits.max];
    for (const [i, amount] of amounts.entries()) {
      expect(await s.cards.payCard(visaId, pay({ amount, paymentId: `pg${i}` })), amount).toEqual({ ok: true });
      expect(await sumOfMovements(), amount).toBe(amount);
      expect(await s.cards.undoLastCardPayment(visaId), amount).toEqual({ ok: true });
      expect(await movements(), amount).toEqual([]);
    }
    expect(await s.cards.paymentShortcuts(visaId, '2026-12-01')).toEqual(limits);
  });

  it('el desglose de un pago con manejo, comisión, intereses, capital y adelanto suma exactamente el pago, y es lo que se registra', async () => {
    const visaId = await cardWithFee({ nevera: '5000', sofa: '7000' });
    const result = await s.cards.previewCardPayment(visaId, pay({ amount: '504000' }));
    if (!result.ok) throw new Error(result.error);
    const { preview } = result;
    const sum = (amounts: string[]) => amounts.reduce((total, a) => total + BigInt(a), 0n);
    const parts = {
      fees: sum(preview.fees.map((f) => f.amount)),
      commission: sum(preview.purchases.map((p) => p.commission)),
      interest: sum(preview.purchases.map((p) => p.interest)),
      capital: sum(preview.purchases.map((p) => p.capital)),
      advance: sum(preview.purchases.map((p) => p.advanceCapital)),
      extra: sum(preview.purchases.map((p) => p.extra)),
    };
    // El pago siguiente (18 ene) son las cuotas 2 de las dos; los 50.000 que sobran bajan las cuotas de una de ellas.
    expect(parts).toEqual({ fees: 18_000n, commission: 12_000n, interest: 24_000n, capital: 200_000n, advance: 200_000n, extra: 50_000n });
    expect(Object.values(parts).reduce((a, b) => a + b, 0n)).toBe(BigInt(preview.total));

    expect(await s.cards.payCard(visaId, pay({ amount: '504000', expected: preview.signature }))).toEqual({ ok: true });
    for (const p of preview.purchases) {
      const recorded = (await movements()).filter((t) => t.description.includes(p.description)).map((t) => t.amount);
      expect(sum(recorded), p.description).toBe(sum([p.commission, p.interest, p.capital, p.advanceCapital, p.extra]));
    }
    expect(await sumOfMovements()).toBe(preview.total);
  });

  describe('una compra que queda pagada muestra todo su capital y no cuenta como adelanto', () => {
    /** El desglose como se lee: manejo y una línea por compra. Comprueba que suma el pago y que es lo que se registra. */
    async function breakdown(id: string, amount: string) {
      const result = await s.cards.previewCardPayment(id, pay({ amount }));
      if (!result.ok) throw new Error(result.error);
      const { preview } = result;
      const sum = (amounts: string[]) => amounts.reduce((total, a) => total + BigInt(a), 0n);
      const lines = preview.purchases.map((p) => sum([p.commission, p.interest, p.capital, p.advanceCapital, p.extra]).toString());
      expect(sum([...preview.fees.map((f) => f.amount), ...lines]).toString()).toBe(amount);

      expect(await s.cards.payCard(id, pay({ amount, expected: preview.signature }))).toEqual({ ok: true });
      for (const p of preview.purchases) {
        const recorded = (await movements()).filter((t) => t.description.includes(p.description)).map((t) => t.amount);
        expect(sum(recorded), p.description).toBe(sum([p.commission, p.interest, p.capital, p.advanceCapital, p.extra]));
      }
      expect(await sumOfMovements()).toBe(amount);
      return preview.purchases.map((p) => ({
        line: [p.description, p.capital, p.interest, p.commission, p.paidOff],
        next: [p.advanceCapital, p.advanceDueDates],
        lowers: [p.extra, p.lowered],
      }));
    }
    const none = { next: ['0', []], lowers: ['0', null] };

    it('pago total: todas con su capital completo y ningún adelanto', async () => {
      const visaId = await cardWithFee({ nevera: '5000', sofa: '7000' });
      expect(await breakdown(visaId, '1854000')).toEqual([
        { line: ['Nevera', '1200000', '24000', '5000', true], ...none },
        { line: ['Sofá', '600000', '0', '7000', true], ...none },
      ]);
    });

    it('dos compras de la misma fecha: lo que sobra baja las cuotas de la primera por id; la otra solo recibe su pago siguiente', async () => {
      const visaId = await cardWithFee({ nevera: '5000', sofa: '7000' });
      // 254.000 de lo debido y 200.000 al 18 ene (la cuota 2 de las dos). Los 850.000 que sobran van a la Nevera (misma
      // fecha de compra que el Sofá, id menor): sus 10 cuotas que siguen bajan de 1.000.000 a 150.000, de 15.000.
      expect(await breakdown(visaId, '1304000')).toEqual([
        { line: ['Nevera', '100000', '24000', '5000', false], next: ['100000', ['2027-01-18']], lowers: ['850000', { count: 10, amount: '15000' }] },
        { line: ['Sofá', '100000', '0', '7000', false], next: ['100000', ['2027-01-18']], lowers: ['0', null] },
      ]);
    });

    it('la que sigue debiendo no toma las fechas de otra que vence antes y queda pagada', async () => {
      // El 1 dic no se debe nada: el pago siguiente es el del 18 ene, solo del Libro (1 cuota), que queda pagado; los
      // 50.000 que sobran bajan las 3 cuotas del Curso (desde el 18 feb): 250.000 en 3, la mayor de 83.334.
      expect(await s.cards.addPurchase(advance({ description: 'Libro', amount: '40000', installments: 1, firstDueDate: '2027-01-18', commission: undefined }))).toEqual({ ok: true });
      expect(await s.cards.addPurchase(advance({ description: 'Curso', amount: '300000', installments: 3, firstDueDate: '2027-02-18', commission: undefined }))).toEqual({ ok: true });
      now = DEC_1;
      expect(await breakdown(cardId, '90000')).toEqual([
        { line: ['Libro', '40000', '0', '0', true], ...none },
        { line: ['Curso', '0', '0', '0', false], next: ['0', []], lowers: ['50000', { count: 3, amount: '83334' }] },
      ]);
    });
  });

  it('recorta la descripción del movimiento de la comisión a 160 caracteres', async () => {
    expect(await s.cards.addPurchase(advance({ description: 'A'.repeat(160) }))).toEqual({ ok: true });
    now = DEC_1;
    expect(await s.cards.payCard(cardId, pay({ amount: '5000' }))).toEqual({ ok: true });
    expect((await movements()).map((t) => t.description)).toEqual([`${'A'.repeat(160 - ' (comisión)'.length)} (comisión)`]);
  });

  it('REVIEW 2: deshacer quita el movimiento de la comisión y la comisión se vuelve a deber', async () => {
    await advanceOnDec1();
    const before = { shortcuts: await shortcuts(), commitments: await commissionCommitments() };
    expect(before.commitments.map((c) => [c.date, c.amount.amount])).toEqual([['2026-12-18', '5000']]);
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    expect((await movements()).map((t) => t.description)).toContain('Avance a cuenta (comisión)');
    expect(await commissionCommitments()).toHaveLength(0);
    expect(await s.cards.undoLastCardPayment(cardId, { paymentId: 'pg1' })).toEqual({ ok: true });
    expect({ shortcuts: await shortcuts(), commitments: await commissionCommitments() }).toEqual(before);
    expect(before.shortcuts).toEqual({ ok: true, thisMonth: '130000', max: '1005000' });
    expect(await db.getAll('transactions')).toEqual([]);
  });

  it('el mismo pago enviado dos veces no escribe nada más', async () => {
    await advanceOnDec1();
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    const once = { payments: await db.getAll('cardPayments'), transactions: await db.getAll('transactions') };
    expect(once.payments).toHaveLength(1);
    expect(once.transactions).toHaveLength(2);
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    expect({ payments: await db.getAll('cardPayments'), transactions: await db.getAll('transactions') }).toEqual(once);
  });

  it('el 5 ene, con las cuotas 2 y 3 adelantadas, lo de este mes es 0 y el máximo 625.000', async () => {
    await advanceOnDec1();
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    now = JAN_5;
    expect(await shortcuts('2027-01-05')).toEqual({ ok: true, thisMonth: '0', max: '625000' });
  });

  it('cambiar la comisión entre el desglose y el pago: avisa y no escribe nada', async () => {
    const id = await advanceOnDec1();
    const shown = await s.cards.previewCardPayment(cardId, pay());
    if (!shown.ok) throw new Error(shown.error);
    expect(await s.cards.updatePurchase(id, advance({ commission: '7000' }))).toEqual({ ok: true });
    expect(await s.cards.payCard(cardId, pay({ expected: shown.preview.signature }))).toEqual({ ok: false, error: CARD_CHANGED });
    expect(await db.getAll('cardPayments')).toEqual([]);
    expect(await db.getAll('transactions')).toEqual([]);
  });

  it('la compra queda pagada solo si el pago cubre también toda la comisión', async () => {
    const id = await advanceOnDec1();
    const paidOff = async (amount: string) => {
      const result = await s.cards.previewCardPayment(cardId, pay({ amount }));
      if (!result.ok) throw new Error(result.error);
      return result.preview.purchases.map((p) => p.paidOff);
    };
    expect(await paidOff('1004999')).toEqual([false]);
    expect(await paidOff('1005000')).toEqual([true]);
    // Un pago guardado que cubrió todo el capital pero no la comisión: solo falta la comisión.
    await db.put('cardPayments', {
      id: 'solo-capital',
      cardId,
      seq: 1,
      paidOn: '2026-12-01T00:00:00.000Z',
      fromAccountId: accountId,
      total: '1000000',
      currency: 'COP',
      extraMode: null,
      allocations: Array.from({ length: 8 }, (_, i) => ({ kind: 'INSTALLMENT' as const, purchaseId: id, number: i + 1, interest: '0', capital: '125000' })),
      transactionIds: [],
    });
    expect(await shortcuts()).toEqual({ ok: true, thisMonth: '5000', max: '5000' });
    expect(await paidOff('2000')).toEqual([false]);
    expect(await paidOff('5000')).toEqual([true]);
  });

  it('antes del primer corte, pagar todo (con la comisión aún no facturada) la deja pagada', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    const all = await s.cards.previewCardPayment(cardId, pay({ amount: '1005000', paidOn: '2026-11-03' }));
    expect(all.ok && all.preview.purchases.map((p) => p.paidOff)).toEqual([true]);
    const almost = await s.cards.previewCardPayment(cardId, pay({ amount: '1004999', paidOn: '2026-11-03' }));
    expect(almost.ok && almost.preview.purchases.map((p) => p.paidOff)).toEqual([false]);
  });

  it('con comisión y otra compra en la misma tarjeta, cada una dice si queda pagada', async () => {
    await advanceOnDec1();
    expect(await s.cards.addPurchase(advance({ description: 'Libro', amount: '40000', installments: 1, commission: '0' }))).toEqual({ ok: true });
    const [avance, libro] = [await purchaseIdOf('Avance a cuenta'), await purchaseIdOf('Libro')];
    const result = await s.cards.previewCardPayment(cardId, pay({ amount: '170000' }));
    expect(result.ok && result.preview.purchases.map((p) => [p.purchaseId, p.paidOff]).sort()).toEqual([[avance, false], [libro, true]].sort());
  });
});

describe('la comisión en la fila de cada compra', () => {
  const views = async () => (await s.cards.list()).find((c) => c.id === cardId)!.purchases;

  it('trae la comisión y lo que falta de ella; pagada en parte, solo el resto', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    now = DEC_1;
    expect((await views())[0]).toMatchObject({ commission: '5000', commissionOwed: '5000', next: { number: 1, capital: '125000' } });
    expect(await s.cards.payCard(cardId, pay({ amount: '3000' }))).toEqual({ ok: true });
    expect((await views())[0]).toMatchObject({ commission: '5000', commissionOwed: '2000' });
  });

  it('una compra registrada con cuotas ya pagadas no debe comisión', async () => {
    expect(await s.cards.addPurchase(advance({ paidInstallments: 2 }))).toEqual({ ok: true });
    expect((await views())[0]).toMatchObject({ commission: '5000', commissionOwed: '0', paidCount: 2, next: { number: 3, capital: '125000' } });
  });

  it('con todo el capital pagado pero no la comisión, la dice y sigue entre lo que aún se debe', async () => {
    expect(await s.cards.addPurchase(advance({ description: 'Terminada', amount: '100', installments: 1, commission: undefined, paidInstallments: 1 }))).toEqual({ ok: true });
    const done = (await stored()).id;
    expect(await s.cards.addPurchase(advance({ firstDueDate: '2027-01-18' }))).toEqual({ ok: true });
    const purchaseId = (await db.getAll('cardPurchases')).find((p) => p.id !== done)!.id;
    await db.put('cardPayments', {
      id: 'solo-capital',
      cardId,
      seq: 1,
      paidOn: '2026-12-01T00:00:00.000Z',
      fromAccountId: accountId,
      total: '1000000',
      currency: 'COP',
      extraMode: null,
      allocations: Array.from({ length: 8 }, (_, i) => ({ kind: 'INSTALLMENT' as const, purchaseId, number: i + 1, interest: '0', capital: '125000' })),
      transactionIds: [],
    });
    now = DEC_1;
    expect((await views()).map((p) => [p.description, p.next, p.commissionOwed, p.paidCount, p.installmentCount])).toEqual([
      ['Avance a cuenta', null, '5000', 8, 8],
      ['Terminada', null, '0', 1, 1],
    ]);
  });
});

describe('extracto de la tarjeta', () => {
  const statement = async () => (await s.cards.list()).find((c) => c.id === cardId)!.statement;
  const linesSum = (v: NonNullable<Awaited<ReturnType<typeof statement>>>) =>
    BigInt(v.installments) + BigInt(v.interest) + BigInt(v.fees) + BigInt(v.commissions) - BigInt(v.advance);

  it('el 1 dic trae fecha límite, periodo, líneas, mínimo 130.000 y total 1.005.000', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    now = DEC_1;
    expect(await statement()).toEqual({
      dueDate: '2026-12-18',
      period: { from: '2026-10-29', to: '2026-11-28', closed: true },
      installments: '125000',
      interest: '0',
      fees: '0',
      commissions: '5000',
      advance: '0',
      minimumPayment: '130000',
      totalPayment: '1005000',
    });
  });

  it('con manejo e intereses, cada valor va en su línea y coincide con los atajos de pagar', async () => {
    const visaId = await cardWithFee({ nevera: '5000' });
    const visa = (await s.cards.list()).find((c) => c.id === visaId)!.statement!;
    expect(visa).toMatchObject({ installments: '200000', interest: '24000', fees: '18000', commissions: '5000', advance: '0', minimumPayment: '247000' });
    expect(linesSum(visa)).toBe(247000n);
    expect(await s.cards.paymentShortcuts(visaId, '2026-12-01')).toEqual({ ok: true, thisMonth: visa.minimumPayment, max: visa.totalPayment });
  });

  it('tras pagar de más, el adelanto se descuenta en el extracto siguiente', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    now = DEC_1;
    expect(await s.cards.payCard(cardId, pay({ amount: '200000' }))).toEqual({ ok: true });
    now = JAN_5;
    const v = (await statement())!;
    expect(v).toMatchObject({ dueDate: '2027-01-18', installments: '125000', commissions: '0', advance: '70000', minimumPayment: '55000', totalPayment: '805000' });
    expect(linesSum(v)).toBe(55000n);
  });

  it('antes del primer corte el mínimo es 0 y el total ya se puede pagar', async () => {
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    expect(await statement()).toMatchObject({ dueDate: '2026-11-18', installments: '0', commissions: '0', minimumPayment: '0', totalPayment: '1005000' });
  });

  it('el periodo trae si ya cerró: abierto hasta el día del corte, cerrado desde el siguiente', async () => {
    expect(await s.cards.addPurchase(advance({ paidInstallments: 1 }))).toEqual({ ok: true });
    const period = { from: '2026-11-29', to: '2026-12-28' };
    now = new Date('2026-12-28T17:00:00Z');
    expect(await statement()).toMatchObject({ dueDate: '2027-01-18', period: { ...period, closed: false }, minimumPayment: '0', totalPayment: '875000' });
    now = new Date('2026-12-29T17:00:00Z');
    expect(await statement()).toMatchObject({ dueDate: '2027-01-18', period: { ...period, closed: true }, minimumPayment: '125000', totalPayment: '875000' });
  });

  it('sin día de corte no hay periodo', async () => {
    expect(await s.cards.createCard({ name: 'Sin corte', dueDay: 18, paymentAccountId: accountId, feeKind: 'NONE' })).toEqual({ ok: true });
    const id = (await s.cards.list()).find((c) => c.name === 'Sin corte')!.id;
    expect(await s.cards.addPurchase(advance({ cardId: id }))).toEqual({ ok: true });
    expect((await s.cards.list()).find((c) => c.id === id)!.statement).toMatchObject({ period: null, totalPayment: '1005000' });
  });

  it('hay extracto justo cuando se puede pagar: comisión sin facturar, con adelanto y con todo pagado', async () => {
    const check = async (on: string, max: string) => {
      const card = (await s.cards.list()).find((c) => c.id === cardId)!;
      expect(await s.cards.paymentShortcuts(cardId, on)).toMatchObject({ ok: true, max });
      expect(card.payable, on).toBe(max !== '0');
      expect(card.statement?.totalPayment ?? null, on).toBe(max === '0' ? null : max);
    };
    expect(await s.cards.addPurchase(advance())).toEqual({ ok: true });
    await check('2026-11-03', '1005000');
    now = DEC_1;
    expect(await s.cards.payCard(cardId, pay())).toEqual({ ok: true });
    now = JAN_5;
    await check('2027-01-05', '625000');
    expect(await s.cards.payCard(cardId, pay({ amount: '625000', paidOn: '2027-01-05', paymentId: 'pg2' }))).toEqual({ ok: true });
    await check('2027-01-05', '0');
  });

  it('sin nada que pagar no hay extracto', async () => {
    expect((await s.cards.list())[0]).toMatchObject({ payable: false, statement: null });
  });
});
