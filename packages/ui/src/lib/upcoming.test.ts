import { describe, expect, it } from 'vitest';
import type { CommitmentCard, CommitmentView } from './types';
import { cardPaymentSummary, upcomingLines, type UpcomingLine } from './upcoming';

const cop = (amount: number) => ({ amount: String(amount), currency: 'COP' });

let seq = 0;
const expense = (date: string, amount: number, description = 'Arriendo'): CommitmentView => ({
  scheduledExpenseId: `s${++seq}`,
  description,
  accountId: 'bc',
  date,
  amount: cop(amount),
});

const blue = { cardId: 'azul', cardName: 'Tarjeta azul' };
const red = { cardId: 'roja', cardName: 'Tarjeta roja' };
const cardLine = (
  date: string,
  amount: number,
  card: Pick<CommitmentCard, 'cardId' | 'cardName'> & Partial<CommitmentCard>,
  description = 'Mercado (cuota 1/3)',
): CommitmentView => ({
  scheduledExpenseId: `p${++seq}`,
  description,
  accountId: 'bc',
  date,
  amount: cop(amount),
  card: { part: 'INSTALLMENT', hasInterest: false, overdue: false, ...card },
});

const total = (lines: readonly UpcomingLine[]) =>
  lines.reduce((a, l) => a + BigInt(l.kind === 'card' ? l.amount.amount : l.commitment.amount.amount), 0n);
const view = (lines: readonly UpcomingLine[]) =>
  lines.map((l) => (l.kind === 'card' ? [l.title, l.date, l.amount.amount, l.summary] : [l.commitment.description, l.commitment.date, l.commitment.amount.amount]));

describe('upcomingLines: un pago por tarjeta y fecha', () => {
  it('una tarjeta en una fecha: una sola línea con la suma exacta', () => {
    const lines = upcomingLines([
      cardLine('2026-12-18', 100_000, { ...blue, hasInterest: true }),
      cardLine('2026-12-18', 80_000, blue, 'Zapatos (cuota 2/6)'),
      cardLine('2026-12-18', 120_460, { ...blue, hasInterest: true }, 'Mercado (cuota 3/7)'),
      cardLine('2026-12-18', 6_000, blue, 'Libro (cuota 1/1)'),
      cardLine('2026-12-18', 26_000, { ...blue, part: 'FEE' }, 'Manejo Tarjeta azul (noviembre 2026)'),
    ]);
    expect(view(lines)).toEqual([['Pago de Tarjeta azul', '2026-12-18', '332460', '4 cuotas, intereses y manejo']]);
    expect(lines[0]).toMatchObject({ kind: 'card', cardId: 'azul', accountId: 'bc' });
  });

  it('dos tarjetas en la misma fecha: dos líneas', () => {
    const lines = upcomingLines([cardLine('2026-12-18', 100, blue), cardLine('2026-12-18', 200, red), cardLine('2026-12-18', 300, blue)]);
    expect(view(lines)).toEqual([
      ['Pago de Tarjeta azul', '2026-12-18', '400', '2 cuotas'],
      ['Pago de Tarjeta roja', '2026-12-18', '200', '1 cuota'],
    ]);
  });

  it('una tarjeta en dos fechas: dos líneas', () => {
    const lines = upcomingLines([cardLine('2026-12-18', 100, blue), cardLine('2027-01-18', 100, blue)]);
    expect(view(lines)).toEqual([
      ['Pago de Tarjeta azul', '2026-12-18', '100', '1 cuota'],
      ['Pago de Tarjeta azul', '2027-01-18', '100', '1 cuota'],
    ]);
    expect(new Set(lines.map((l) => l.key)).size).toBe(2);
  });

  it('solo manejo: «Manejo»', () => {
    expect(view(upcomingLines([cardLine('2026-12-18', 26_000, { ...blue, part: 'FEE' }, 'Manejo Tarjeta azul (noviembre 2026)')]))).toEqual([
      ['Pago de Tarjeta azul', '2026-12-18', '26000', 'Manejo'],
    ]);
  });

  it('con comisión la menciona', () => {
    const lines = upcomingLines([
      cardLine('2026-12-18', 5_000, { ...blue, part: 'COMMISSION' }, 'Avance (comisión)'),
      cardLine('2026-12-18', 125_000, blue, 'Avance (cuota 1/8)'),
    ]);
    expect(view(lines)).toEqual([['Pago de Tarjeta azul', '2026-12-18', '130000', '1 cuota y comisión']]);
  });

  it('lo vencido (fijado al inicio del periodo) se avisa', () => {
    const lines = upcomingLines([
      cardLine('2026-12-14', 64_000, { ...blue, overdue: true }),
      cardLine('2026-12-14', 26_000, { ...blue, part: 'FEE' }),
    ]);
    expect(view(lines)).toEqual([['Pago de Tarjeta azul', '2026-12-14', '90000', '1 cuota y manejo · incluye lo vencido']]);
  });

  it('«intereses» solo si alguna cuota del grupo lleva interés', () => {
    expect(view(upcomingLines([cardLine('2026-12-18', 1, blue), cardLine('2026-12-18', 1, blue)]))[0]![3]).toBe('2 cuotas');
    expect(view(upcomingLines([cardLine('2026-12-18', 1, blue), cardLine('2026-12-18', 1, { ...blue, hasInterest: true })]))[0]![3]).toBe('2 cuotas e intereses');
  });

  it('los gastos que no son de tarjeta quedan igual y el orden sigue por fecha', () => {
    const rent = expense('2026-12-15', 900_000);
    const gym = expense('2026-12-20', 80_000, 'Gimnasio');
    const lines = upcomingLines([rent, cardLine('2026-12-18', 100, blue), cardLine('2026-12-18', 50, red), cardLine('2026-12-18', 100, blue), gym]);
    expect(view(lines)).toEqual([
      ['Arriendo', '2026-12-15', '900000'],
      ['Pago de Tarjeta azul', '2026-12-18', '200', '2 cuotas'],
      ['Pago de Tarjeta roja', '2026-12-18', '50', '1 cuota'],
      ['Gimnasio', '2026-12-20', '80000'],
    ]);
    expect(lines[0]).toEqual({ kind: 'single', key: expect.any(String), commitment: rent });
    expect(lines[3]).toEqual({ kind: 'single', key: expect.any(String), commitment: gym });
  });

  it('la suma no cambia: lo de antes es igual a lo de después', () => {
    const input = [
      expense('2026-12-15', 900_000),
      ...Array.from({ length: 9 }, (_, i) => cardLine(i < 5 ? '2026-12-18' : '2027-01-18', 1_000 + i * 7, i % 2 ? blue : red)),
      cardLine('2026-12-18', 26_000, { ...blue, part: 'FEE' }),
      expense('2027-01-05', 333),
    ];
    const before = input.reduce((a, c) => a + BigInt(c.amount.amount), 0n);
    expect(total(upcomingLines(input))).toBe(before);
  });

  it('más de 5 compras de tarjeta dejan sitio a los demás gastos entre los 5 primeros', () => {
    const purchases = Array.from({ length: 7 }, (_, i) => cardLine('2026-12-18', 10_000, blue, `Compra ${i} (cuota 1/2)`));
    const lines = upcomingLines([expense('2026-12-15', 900_000), ...purchases, expense('2026-12-20', 80_000, 'Gimnasio'), expense('2026-12-28', 50_000, 'Internet')]);
    expect(view(lines.slice(0, 5)).map((l) => l[0])).toEqual(['Arriendo', 'Pago de Tarjeta azul', 'Gimnasio', 'Internet']);
  });

  it('sin nombre de tarjeta nunca queda «Pago de » vacío', () => {
    expect(view(upcomingLines([cardLine('2026-12-18', 1, { cardId: 'x', cardName: '' })]))[0]![0]).toBe('Pago de tarjeta');
    expect(view(upcomingLines([cardLine('2026-12-18', 1, { cardId: 'x', cardName: '   ' })]))[0]![0]).toBe('Pago de tarjeta');
  });

  it('sin datos de tarjeta (la web y la API) no agrupa nada', () => {
    const plain = [expense('2026-12-18', 1, 'Nevera (cuota 1/12)'), expense('2026-12-18', 1, 'Nevera (cuota 2/12)')];
    expect(upcomingLines(plain).map((l) => l.kind)).toEqual(['single', 'single']);
    expect(new Set(upcomingLines(plain).map((l) => l.key)).size).toBe(2);
  });
});

describe('cardPaymentSummary', () => {
  const none = { installments: 0, commissions: 0, fee: false, interest: false, overdue: false };
  it('arma la frase en español con «y», «e» y comas', () => {
    expect(cardPaymentSummary({ ...none, installments: 1 })).toBe('1 cuota');
    expect(cardPaymentSummary({ ...none, installments: 4, interest: true })).toBe('4 cuotas e intereses');
    expect(cardPaymentSummary({ ...none, installments: 4, interest: true, fee: true })).toBe('4 cuotas, intereses y manejo');
    expect(cardPaymentSummary({ ...none, installments: 2, interest: true, fee: true, commissions: 1 })).toBe('2 cuotas, intereses, manejo y comisión');
    expect(cardPaymentSummary({ ...none, installments: 2, commissions: 2 })).toBe('2 cuotas y comisiones');
    expect(cardPaymentSummary({ ...none, fee: true })).toBe('Manejo');
    expect(cardPaymentSummary({ ...none, commissions: 1 })).toBe('Comisión');
    expect(cardPaymentSummary({ ...none, fee: true, overdue: true })).toBe('Manejo · incluye lo vencido');
  });
});
