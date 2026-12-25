import { Money, type Commitment } from '@finanzas/domain';
import { describe, expect, it } from 'vitest';
import { commitmentView } from './commitment-view';

const cop = (n: number) => Money.of(n, 'COP');
const base: Commitment = { scheduledExpenseId: 'p1', description: 'Mercado (cuota 1/3)', accountId: 'bc', date: new Date('2026-12-14T00:00:00Z'), amount: cop(120_000) };
const names = new Map([['azul', 'Tarjeta azul']]);

describe('commitmentView', () => {
  it('copia lo de la tarjeta: nombre, parte, si lleva interés y si estaba vencido', () => {
    const c: Commitment = { ...base, kind: 'CARD_INSTALLMENT', card: { cardId: 'azul', part: 'INSTALLMENT', interest: cop(2_400), overdue: true } };
    expect(commitmentView(c, names)).toEqual({
      scheduledExpenseId: 'p1',
      description: 'Mercado (cuota 1/3)',
      accountId: 'bc',
      date: '2026-12-14',
      amount: { amount: '120000', currency: 'COP' },
      card: { cardId: 'azul', cardName: 'Tarjeta azul', part: 'INSTALLMENT', hasInterest: true, overdue: true },
    });
  });

  it('sin interés por pagar: hasInterest falso', () => {
    const c: Commitment = { ...base, card: { cardId: 'azul', part: 'FEE', interest: cop(0), overdue: false } };
    expect(commitmentView(c, names).card).toMatchObject({ part: 'FEE', hasInterest: false, overdue: false });
  });

  it('si no se encuentra la tarjeta, la línea queda sola (sin agrupar) en vez de «Pago de »', () => {
    const c: Commitment = { ...base, card: { cardId: 'perdida', part: 'INSTALLMENT', interest: cop(0), overdue: false } };
    const view = commitmentView(c, names);
    expect(view).not.toHaveProperty('card');
    expect(view.description).toBe('Mercado (cuota 1/3)');
  });

  it('un gasto programado no lleva datos de tarjeta', () => {
    expect(commitmentView(base, names)).not.toHaveProperty('card');
  });
});
