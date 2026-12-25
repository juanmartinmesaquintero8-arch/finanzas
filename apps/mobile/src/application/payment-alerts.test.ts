import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { IdbCreditCardRepository } from '@/data/idb-card.repository';
import { createServices, type AppServices } from './create-services';

let dbName = '';
let db: FinanzasDb;
let s: AppServices;
let now: Date;
let accountId = '';

const setToday = (day: string) => {
  now = new Date(`${day}T15:00:00Z`);
};

beforeEach(async () => {
  dbName = `alerts-${Math.random()}`;
  db = await openFinanzasDb(dbName);
  let seq = 0;
  setToday('2026-11-10');
  s = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
  await s.accounts.create({ name: 'Banco Uno', type: 'BANK', initialBalance: '5000000' });
  accountId = (await s.accounts.list())[0]!.id;
});
afterEach(async () => {
  db.close();
  await deleteDB(dbName);
});

const ok = async (result: Promise<{ ok: boolean }>) => expect(await result).toMatchObject({ ok: true });

/** Una tarjeta con una compra de 2 cuotas sin intereses; la primera, el próximo día de pago. Devuelve su id. */
async function cardWithPurchase(name: string, { dueDay = 18, cutDay = 28, amount = '200000' } = {}): Promise<string> {
  await ok(s.cards.createCard({ name, dueDay, cutDay, paymentAccountId: accountId, feeKind: 'NONE' }));
  const card = (await s.cards.list()).find((c) => c.name === name)!;
  const firstDueDate = s.cards.suggestFirstDueDate(card, '2026-11-10')!;
  await ok(s.cards.addPurchase({ cardId: card.id, description: `Compra ${name}`, amount, installments: 2, purchaseDate: '2026-11-10', firstDueDate, withoutInterest: true }));
  return card.id;
}

const pay = (cardId: string, amount: string, paidOn: string) =>
  ok(s.cards.payCard(cardId, { paymentId: `pago-${paidOn}`, amount, paidOn, fromAccountId: accountId }));

describe('avisos de pago para Inicio', () => {
  it('sin tarjetas o sin nada que pagar no hay avisos', async () => {
    expect(await s.summary.paymentAlerts()).toEqual({ alerts: [], unchecked: [] });
    await ok(s.cards.createCard({ name: 'Azul', dueDay: 12, cutDay: 2, paymentAccountId: accountId, feeKind: 'NONE' }));
    expect(await s.summary.paymentAlerts()).toEqual({ alerts: [], unchecked: [] });
  });

  it('avisa desde 5 días antes, el mismo día y después, con el mismo «Pago mínimo» de la tarjeta', async () => {
    const cardId = await cardWithPurchase('Azul');
    for (const [day, daysLeft] of [['2026-12-12', null], ['2026-12-13', 5], ['2026-12-17', 1], ['2026-12-18', 0], ['2026-12-19', -1], ['2027-01-15', -28]] as const) {
      setToday(day);
      const [card] = await s.cards.list();
      const expected = { cardId, cardName: 'Azul', dueDate: '2026-12-18', daysLeft, overdue: day > '2026-12-18', minimumPayment: card!.statement!.minimumPayment };
      expect((await s.summary.paymentAlerts()).alerts, day).toEqual(daysLeft === null ? [] : [expected]);
    }
    // Ya se facturó la segunda cuota: el mínimo suma lo vencido y lo del periodo.
    expect((await s.summary.paymentAlerts()).alerts[0]!.minimumPayment).toBe('200000');
  });

  it('un pago parcial baja el monto y pagar el mínimo quita el aviso', async () => {
    const cardId = await cardWithPurchase('Azul');
    setToday('2026-12-16');
    expect((await s.summary.paymentAlerts()).alerts[0]).toMatchObject({ minimumPayment: '100000' });
    await pay(cardId, '40000', '2026-12-15');
    expect((await s.summary.paymentAlerts()).alerts[0]).toMatchObject({ minimumPayment: '60000' });
    await pay(cardId, '60000', '2026-12-16');
    expect(await s.summary.paymentAlerts()).toEqual({ alerts: [], unchecked: [] });
    setToday('2026-12-19');
    expect(await s.summary.paymentAlerts()).toEqual({ alerts: [], unchecked: [] });
  });

  it('varias tarjetas: primero la vencida, luego la fecha más próxima y, si empatan, por nombre', async () => {
    await cardWithPurchase('Verde', { dueDay: 20 });
    await cardWithPurchase('Roja', { dueDay: 16 });
    await cardWithPurchase('Lila', { dueDay: 18 });
    await cardWithPurchase('Azul', { dueDay: 18 });
    setToday('2026-12-17');
    expect((await s.summary.paymentAlerts()).alerts.map((a) => a.cardName)).toEqual(['Roja', 'Azul', 'Lila', 'Verde']);
  });

  it('usa lo que Inicio ya leyó para la proyección: ninguna lectura nueva a la base', async () => {
    await cardWithPurchase('Azul');
    setToday('2026-12-16');
    await s.summary.projection('2026-12-31');
    const reads = vi.spyOn(db, 'transaction');
    const direct = [vi.spyOn(db, 'getAll'), vi.spyOn(db, 'getAllFromIndex')];
    expect((await s.summary.paymentAlerts()).alerts).toHaveLength(1);
    await s.summary.paymentAlerts();
    for (const spy of [reads, ...direct]) expect(spy).not.toHaveBeenCalled();
  });
});

describe('cuando algo falla', () => {
  /** Daña en la base el pago de una tarjeta: dice que pagó más capital del que tiene la cuota. */
  async function corrupt(cardId: string) {
    await pay(cardId, '40000', '2026-12-15');
    const stored = (await db.getAll('cardPayments')).find((p) => p.cardId === cardId)!;
    const text = JSON.stringify(stored, (_, v: unknown) => (typeof v === 'bigint' ? `#${v}` : v)).replaceAll('40000', '140000');
    await db.put('cardPayments', JSON.parse(text, (_, v: unknown) => (typeof v === 'string' && v.startsWith('#') ? BigInt(v.slice(1)) : v)) as typeof stored);
    s.bus.emit();
    return stored;
  }

  it('una tarjeta con datos dañados no esconde el aviso de las demás, y se dice cuál no se pudo revisar', async () => {
    const broken = await cardWithPurchase('Dañada');
    await cardWithPurchase('Azul');
    setToday('2026-12-16');
    const good = await corrupt(broken);
    const { alerts, unchecked } = await s.summary.paymentAlerts();
    expect(alerts.map((a) => a.cardName)).toEqual(['Azul']);
    expect(unchecked).toEqual([{ cardId: broken, cardName: 'Dañada' }]);

    // Corregido el dato, la nota se va.
    await db.put('cardPayments', good);
    s.bus.emit();
    expect((await s.summary.paymentAlerts()).unchecked).toEqual([]);
  });

  it('si falla la lectura, la siguiente carga lo intenta otra vez, también para la proyección', async () => {
    await cardWithPurchase('Azul');
    setToday('2026-12-16');
    vi.spyOn(IdbCreditCardRepository.prototype, 'findAll').mockRejectedValueOnce(new Error('lectura'));
    const [alerts, projection] = await Promise.allSettled([s.summary.paymentAlerts(), s.summary.projection('2026-12-31')]);
    expect([alerts.status, projection.status]).toEqual(['rejected', 'rejected']);
    expect((await s.summary.paymentAlerts()).alerts).toHaveLength(1);
    expect((await s.summary.projection('2026-12-31')).commitments).not.toHaveLength(0);
  });
});

describe('recordatorio de pago', () => {
  it('arma el archivo de la tarjeta con el reloj de la app, sin tocar los datos', async () => {
    await cardWithPurchase('Visa Azul', { dueDay: 31 });
    const card = (await s.cards.list())[0]!;
    const before = s.bus.version;
    const file = s.paymentReminder(card);
    expect(file.fileName).toBe('recordatorio-pago-visa-azul.ics');
    expect(file.text).toContain('DTSTAMP:20261110T150000Z\r\n');
    expect(file.text).toContain('DTSTART:20261130T090000\r\n');
    expect(file.text).toContain(card.id);
    expect(s.bus.version).toBe(before);
  });
});
