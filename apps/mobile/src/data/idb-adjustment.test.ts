import { CardPurchase, Money, TransactionFactory, createCardPayment, type CardPayment, type StatementAdjustment } from '@finanzas/domain';
import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from './database';
import { IdbLedgerStore } from './idb-ledger-store';
import { toCardPurchase, toStoredCardPayment, toStoredCardPurchase } from './mappers';

let name = '';
let db: FinanzasDb;
let n = 0;

const cop = (v: number) => Money.of(v, 'COP');
const day = (s: string) => new Date(`${s}T00:00:00Z`);

const statement = (over: Partial<StatementAdjustment> = {}): StatementAdjustment => ({
  madeOn: day('2026-04-02'),
  afterSeq: 0,
  dueDate: day('2026-04-15'),
  capital: cop(100_000),
  interest: cop(21_300),
  balance: cop(1_000_000),
  remaining: 10,
  nextDueDate: day('2026-05-15'),
  dueDayAnchor: 15,
  ...over,
});

const nevera = (over: Record<string, unknown> = {}) =>
  CardPurchase.create({
    id: 'p1', cardId: 'c1', description: 'Nevera', amount: cop(1_200_000), installments: 12, purchaseDate: day('2026-03-02'), firstDueDate: day('2026-04-15'),
    monthlyRatePpm: 20_000, paidInstallments: 0, ...over,
  });

const payment = (id: string, seq: number, purchaseId = 'p1'): CardPayment =>
  createCardPayment({
    id,
    cardId: 'c1',
    seq,
    paidOn: day('2026-04-01'),
    fromAccountId: 'a1',
    total: cop(1_000),
    allocations: [{ kind: 'INSTALLMENT', purchaseId, number: 1, interest: cop(0), capital: cop(1_000) }],
    transactionIds: [`pt-${id}-01`],
  });

beforeEach(async () => {
  name = `adjustment-${++n}-${Math.random()}`;
  db = await openFinanzasDb(name);
  await db.put('creditCards', {
    id: 'c1', name: 'Visa', dueDay: 15, paymentAccountId: 'a1', feeKind: 'NONE', feeAmount: null, currency: 'COP', rateBasis: null, ratePpm: null, feeStartMonth: '2026-03', feesSettledThrough: null,
  });
});
afterEach(async () => {
  db.close();
  await deleteDB(name);
});

describe('el ajuste dentro de la compra guardada', () => {
  it('se guarda como texto y fechas ISO y vuelve igual; sin ajuste la fila no lo trae', () => {
    const adjusted = nevera().adjust(statement());
    const row = toStoredCardPurchase(adjusted);
    expect(row.adjustment).toEqual({
      madeOn: '2026-04-02T00:00:00.000Z',
      afterSeq: 0,
      dueDate: '2026-04-15T00:00:00.000Z',
      capital: '100000',
      interest: '21300',
      balance: '1000000',
      remaining: 10,
      nextDueDate: '2026-05-15T00:00:00.000Z',
      dueDayAnchor: 15,
    });
    expect(toCardPurchase(row).toProps()).toEqual(adjusted.toProps());
    expect('adjustment' in toStoredCardPurchase(nevera())).toBe(false);
    expect(toCardPurchase({ ...toStoredCardPurchase(nevera()), adjustment: null }).adjustment).toBeUndefined();
  });
});

describe('writeAdjustment', () => {
  it('guarda si la compra y el último pago siguen como se leyeron', async () => {
    await db.put('cardPurchases', toStoredCardPurchase(nevera()));
    expect(await new IdbLedgerStore(db).writeAdjustment(nevera(), nevera().adjust(statement()), 0)).toBe(true);
    expect((await db.get('cardPurchases', 'p1'))!.adjustment?.interest).toBe('21300');
  });

  it('no escribe si entró un pago a la tarjeta o la compra cambió entretanto', async () => {
    const store = new IdbLedgerStore(db);
    await db.put('cardPurchases', toStoredCardPurchase(nevera()));
    await db.put('cardPayments', toStoredCardPayment(payment('x1', 1)));
    expect(await store.writeAdjustment(nevera(), nevera().adjust(statement()), 0)).toBe(false);
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement({ interest: cop(1) }))));
    expect(await store.writeAdjustment(nevera(), nevera().adjust(statement({ afterSeq: 1 })), 1)).toBe(false);
    expect((await db.get('cardPurchases', 'p1'))!.adjustment?.interest).toBe('1');
  });

  it('no escribe si entretanto solo cambió el día de pago guardado en el ajuste', async () => {
    const store = new IdbLedgerStore(db);
    const read = nevera().adjust(statement());
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement({ dueDayAnchor: 31 }))));
    expect(await store.writeAdjustment(read, nevera(), 0)).toBe(false);
    expect((await db.get('cardPurchases', 'p1'))!.adjustment?.dueDayAnchor).toBe(31);
  });
});

describe('las demás escrituras respetan el ajuste', () => {
  it('un pago único repartido sin el ajuste no se guarda si la compra se cuadró entretanto', async () => {
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement())));
    const p = payment('x1', 1);
    const movement = TransactionFactory.create({ type: 'EXPENSE', id: 'pt-x1-01', accountId: 'a1', amount: cop(1_000), date: day('2026-04-01'), description: 'Pago' });
    expect(await new IdbLedgerStore(db).writeCardPaymentEvent(0, p, [movement], [nevera()])).toBe('changed');
    expect(await db.count('cardPayments')).toBe(0);
  });

  it('un pago del sistema anterior no borra un ajuste hecho entretanto', async () => {
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement())));
    expect(await new IdbLedgerStore(db).writeCardPayment(nevera(), nevera().markPaid(1), [])).toBe(false);
    expect((await db.get('cardPurchases', 'p1'))!.adjustment).toBeTruthy();
  });

  it('deshacer un pago guarda a la vez las compras que cambian, o nada si una cambió', async () => {
    const store = new IdbLedgerStore(db);
    const before = nevera().adjust(statement({ afterSeq: 1 }));
    const after = nevera().adjust(statement({ afterSeq: 0 }));
    await db.put('cardPayments', toStoredCardPayment(payment('x1', 1, 'p2')));
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement({ afterSeq: 1, interest: cop(5) }))));
    expect(await store.removeCardPaymentEvent(payment('x1', 1, 'p2'), [{ before, after }])).toBe(false);
    expect(await db.count('cardPayments')).toBe(1);
    await db.put('cardPurchases', toStoredCardPurchase(before));
    expect(await store.removeCardPaymentEvent(payment('x1', 1, 'p2'), [{ before, after }])).toBe(true);
    expect(await db.count('cardPayments')).toBe(0);
    expect((await db.get('cardPurchases', 'p1'))!.adjustment?.afterSeq).toBe(0);
  });

  it('deshacer un pago no se guarda si entretanto se cuadró otra compra de la tarjeta que ya contaba ese pago', async () => {
    const store = new IdbLedgerStore(db);
    await db.put('cardPayments', toStoredCardPayment(payment('x1', 1, 'p2')));
    await db.put('cardPurchases', toStoredCardPurchase(nevera()));
    // Otra pestaña cuadró «Nevera» con el pago 1 ya hecho: el deshacer que se leyó antes no la cambia.
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement({ afterSeq: 1 }))));
    expect(await store.removeCardPaymentEvent(payment('x1', 1, 'p2'), [])).toBe(false);
    expect(await db.count('cardPayments')).toBe(1);
    // Una compra cuadrada antes de ese pago no estorba.
    await db.put('cardPurchases', toStoredCardPurchase(nevera().adjust(statement({ afterSeq: 0 }))));
    expect(await store.removeCardPaymentEvent(payment('x1', 1, 'p2'), [])).toBe(true);
  });
});
