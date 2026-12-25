import { deleteDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFinanzasDb, type FinanzasDb } from '@/data/database';
import { createServices, type AppServices } from './create-services';

let db: FinanzasDb;
let name: string;
let services: AppServices;
let now: Date;
let accountId: string;

beforeEach(async () => {
  name = `meses-${Math.random()}`;
  db = await openFinanzasDb(name);
  now = new Date('2026-12-29T15:00:00Z');
  let seq = 0;
  services = createServices({ db, now: () => now, newId: () => `id-${++seq}` });
  await services.accounts.create({ name: 'Banco Uno', type: 'BANK', initialBalance: '9000000' });
  accountId = (await services.accounts.list())[0]!.id;
});
afterEach(async () => {
  db.close();
  await deleteDB(name);
});

async function addCard(cardName: string, dueDay: number, cutDay: number, fee?: string): Promise<string> {
  expect(await services.cards.createCard({ name: cardName, dueDay, cutDay, paymentAccountId: accountId, ...(fee ? { feeKind: 'FIXED_MONTHLY' as const, feeAmount: fee } : { feeKind: 'NONE' as const }), rateBasis: 'MV', rateText: '2' })).toEqual({ ok: true });
  return (await services.cards.list()).find((c) => c.name === cardName)!.id;
}
const buy = async (cardId: string, description: string, amount: string, installments: number, firstDueDate: string) =>
  expect(await services.cards.addPurchase({ cardId, description, amount, installments, purchaseDate: '2026-12-10', firstDueDate })).toEqual({ ok: true });

describe('CardMonthsService', () => {
  it('cada tarjeta por aparte y todas juntas, con el alto de cada barra', async () => {
    now = new Date('2026-12-10T15:00:00Z'); // El manejo se cobra desde el ciclo en que se crea la tarjeta.
    const azul = await addCard('Azul', 18, 28, '10000');
    const roja = await addCard('Roja', 5, 20);
    await buy(azul, 'Silla', '200000', 2, '2027-01-18');
    await buy(roja, 'Libros', '50000', 1, '2027-01-05');
    now = new Date('2026-12-29T15:00:00Z');
    const { all, byCard, unchecked } = await services.cardMonths.load();
    expect(unchecked).toEqual([]);
    expect(all.map((m) => [m.month, m.total, m.payments.map((p) => p.cardId)])).toEqual([
      ['2027-01', '165000', [roja, azul]], // 51.000 de Roja y 114.000 de Azul.
      ['2027-02', '112000', [azul]],
    ]);
    const [january, february] = byCard.get(azul)!;
    expect(january).toEqual({
      month: '2027-01',
      total: '114000',
      overdue: '0',
      barPct: 100,
      payments: [
        {
          cardId: azul,
          dueDate: '2027-01-18',
          total: '114000',
          overdue: '0',
          notInMinimum: '0',
          lines: [
            { kind: 'CAPITAL', amount: '100000', overdue: false, dueDate: '2027-01-18', description: 'Silla', installment: { number: 1, count: 2 }, feeMonth: null },
            { kind: 'INTEREST', amount: '4000', overdue: false, dueDate: null, description: null, installment: null, feeMonth: null },
            { kind: 'FEE', amount: '10000', overdue: false, dueDate: '2027-01-18', description: null, installment: null, feeMonth: '2026-12' },
          ],
        },
      ],
    });
    expect(february!.barPct).toBeCloseTo(98.2, 1);
    expect(january!.total).toBe((await services.cards.list()).find((c) => c.id === azul)!.statement!.minimumPayment);
  });

  it('un mes con algo por pagar tiene barra visible, aunque sea muy chico frente al más alto', async () => {
    const azul = await addCard('Azul', 18, 28);
    await buy(azul, 'Moto', '9000000', 1, '2027-01-18');
    await buy(azul, 'Chicle', '1000', 1, '2027-02-18');
    const months = (await services.cardMonths.load()).byCard.get(azul)!;
    expect(months.map((m) => [m.month, m.total])).toEqual([['2027-01', '9180000'], ['2027-02', '1020']]); // Con el 2 % de interés.
    expect(months[1]!.barPct).toBe(2);
  });

  it('usa el día de Colombia: a las 11 p. m. del 18 el pago de ese día todavía no está vencido', async () => {
    const azul = await addCard('Azul', 18, 28);
    await buy(azul, 'Silla', '200000', 2, '2027-01-18');
    now = new Date('2027-01-19T04:00:00Z');
    expect((await services.cardMonths.load()).byCard.get(azul)!.map((m) => [m.month, m.overdue])).toEqual([['2027-01', '0'], ['2027-02', '0']]);
    now = new Date('2027-01-19T05:00:00Z');
    expect((await services.cardMonths.load()).byCard.get(azul)!.map((m) => [m.month, m.overdue])).toEqual([['2027-02', '104000']]);
  });

  it('los datos dañados de una tarjeta no esconden las demás', async () => {
    const azul = await addCard('Azul', 18, 28);
    const roja = await addCard('Roja', 5, 20);
    await buy(azul, 'Silla', '200000', 2, '2027-01-18');
    await buy(roja, 'Libros', '50000', 1, '2027-01-05');
    // Un pago que abona a una cuota más de lo que cobra: no se puede repartir.
    expect(await services.cards.payCard(roja, { paymentId: 'x1', amount: '1000', paidOn: '2026-12-29', fromAccountId: accountId })).toEqual({ ok: true });
    const stored = (await db.getAll('cardPayments'))[0]!;
    const purchaseId = (await db.getAll('cardPurchases')).find((p) => p.cardId === roja)!.id;
    await db.put('cardPayments', { ...stored, total: 99_000n, allocations: [{ kind: 'INSTALLMENT', purchaseId, number: 1, interest: 0n, capital: 99_000n }] } as never);
    const { all, byCard, unchecked } = await services.cardMonths.load();
    expect(unchecked).toEqual([roja]);
    expect(byCard.has(roja)).toBe(false);
    expect(all.map((m) => m.total)).toEqual(['104000', '102000']);
  });

  it('sin tarjetas no hay meses, y no guarda nada', async () => {
    const changed = vi.fn();
    services.bus.subscribe(changed);
    expect(await services.cardMonths.load()).toEqual({ all: [], byCard: new Map(), unchecked: [] });
    expect(changed).not.toHaveBeenCalled();
  });
});
