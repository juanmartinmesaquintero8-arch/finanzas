import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { statementLines, type CardsApi } from '../lib/cards';
import type { Account, CardStatementView, CardView } from '../lib/types';
import { CardsScreen } from './CardsScreen';

const TODAY = '2026-12-01';
const HELP = 'Los intereses son un estimado: el banco los calcula por días y pueden variar unos pesos.';
const accounts: Account[] = [{ id: 'bc', name: 'Bancolombia', type: 'BANK', initialBalance: { amount: '0', currency: 'COP' } }];

/** El avance de 1.000.000 a 8 cuotas con comisión de 5.000, visto el 1 de diciembre. */
const statement = (over: Partial<CardStatementView> = {}): CardStatementView => ({
  dueDate: '2026-12-18',
  period: { from: '2026-10-29', to: '2026-11-28', closed: true },
  installments: '125000',
  interest: '0',
  fees: '0',
  commissions: '5000',
  advance: '0',
  minimumPayment: '130000',
  totalPayment: '1005000',
  ...over,
});

const card = (over: Partial<CardView> = {}): CardView => ({
  id: 'c1',
  name: 'Credito nu',
  dueDay: 18,
  cutDay: 28,
  paymentAccountId: 'bc',
  feeKind: 'NONE',
  feeAmount: null,
  rateBasis: null,
  rateText: null,
  monthlyRatePpm: 0,
  chargesInterest: false,
  debt: '1000000',
  purchases: [],
  pendingFees: [],
  lastPaidFeeMonth: null,
  overdue: '0',
  lastCardPayment: null,
  payable: true,
  nextDueDate: '2026-11-15',
  statement: statement(),
  ...over,
});

const show = (over: Partial<CardView> = {}, today = TODAY) => render(<CardsScreen cards={[card(over)]} accounts={accounts} today={today} api={{ payCard: vi.fn() } as unknown as CardsApi} />);
const extract = () => screen.getByRole('region', { name: 'Extracto de Credito nu' });
/** Las filas del extracto tal como se leen: [etiqueta, valor]. */
const rows = () => {
  const terms = within(extract()).getAllByRole('term');
  const values = within(extract()).getAllByRole('definition');
  expect(values).toHaveLength(terms.length);
  return terms.map((t, i) => [t.textContent, values[i]!.textContent]);
};

describe('statementLines', () => {
  const total = (s: CardStatementView) => statementLines(s).reduce((sum, l) => (l.negative ? sum - BigInt(l.amount) : sum + BigInt(l.amount)), 0n);

  it('omite ceros y la suma con el adelanto negativo es el pago mínimo', () => {
    const s = statement({ dueDate: '2027-02-18', period: null, installments: '425000', commissions: '0', advance: '175000', minimumPayment: '250000', totalPayment: '875000' });
    expect(statementLines(s)).toEqual([
      { label: 'Cuotas del mes', amount: '425000' },
      { label: 'Adelanto aplicado', amount: '175000', negative: true },
    ]);
    expect(total(s)).toBe(BigInt(s.minimumPayment));
  });

  it('con todo, las cinco líneas van en el orden del extracto y suman el pago mínimo', () => {
    const s = statement({ installments: '125000', interest: '12500', fees: '26000', commissions: '5000', advance: '25000', minimumPayment: '143500', totalPayment: '1143500' });
    expect(statementLines(s)).toEqual([
      { label: 'Cuotas del mes', amount: '125000' },
      { label: 'Intereses', amount: '12500' },
      { label: 'Cuota de manejo', amount: '26000' },
      { label: 'Comisiones', amount: '5000' },
      { label: 'Adelanto aplicado', amount: '25000', negative: true },
    ]);
    expect(total(s)).toBe(BigInt(s.minimumPayment));
  });

  it('sin nada este mes no hay líneas', () => {
    expect(statementLines(statement({ installments: '0', commissions: '0', minimumPayment: '0' }))).toEqual([]);
  });
});

describe('extracto dentro de la tarjeta', () => {
  it('muestra el extracto de Credito nu', () => {
    show();
    const ex = extract();
    for (const t of ['Fecha límite 18 dic', 'Periodo 29 oct – 28 nov', 'Cuotas del mes', '$125.000', 'Comisiones', '$5.000', 'Pago mínimo', '$130.000', 'Pago total', '$1.005.000']) {
      expect(within(ex).getByText(t)).toBeInTheDocument();
    }
    expect(within(ex).queryByText('Intereses')).toBeNull();
    expect(within(ex).queryByText(HELP)).toBeNull();
    expect(rows()).toEqual([
      ['Cuotas del mes', '$125.000'],
      ['Comisiones', '$5.000'],
      ['Pago mínimo', '$130.000'],
      ['Pago total', '$1.005.000'],
    ]);
    expect(screen.getByText('Debes en total $1.000.000')).toBeInTheDocument();
  });

  it('el adelanto se lee como resta, con el signo menos escrito', () => {
    show({ statement: statement({ dueDate: '2027-01-18', installments: '125000', commissions: '0', advance: '125000', minimumPayment: '0', totalPayment: '625000' }) }, '2027-01-05');
    expect(rows()).toEqual([
      ['Cuotas del mes', '$125.000'],
      ['Adelanto aplicado', '−$125.000'],
      ['Pago mínimo', '$0'],
      ['Pago total', '$625.000'],
    ]);
  });

  it('con intereses explica que son un estimado', () => {
    show({ statement: statement({ interest: '20000', minimumPayment: '150000', totalPayment: '1025000' }) });
    expect(rows()).toContainEqual(['Intereses', '$20.000']);
    expect(within(extract()).getByText(HELP)).toBeInTheDocument();
  });

  it('si este mes no toca pagar pero se puede abonar, muestra el mínimo en $0 y el total', () => {
    show({ statement: statement({ installments: '0', commissions: '0', minimumPayment: '0' }) });
    expect(within(extract()).getByText('Fecha límite 18 dic')).toBeInTheDocument();
    expect(rows()).toEqual([
      ['Pago mínimo', '$0'],
      ['Pago total', '$1.005.000'],
    ]);
  });

  it.each([
    ['en diciembre', '2026-12-31'],
    ['en enero', '2027-01-20'],
  ])('un periodo que cruza de año lleva el año en los dos extremos, visto %s', (_, today) => {
    show({ statement: statement({ dueDate: '2027-01-30', period: { from: '2026-12-29', to: '2027-01-28', closed: true } }) }, today);
    expect(within(extract()).getByText('Periodo 29 dic 2026 – 28 ene 2027')).toBeInTheDocument();
  });

  describe('mientras el periodo no ha cerrado', () => {
    const open = (over: Partial<CardStatementView> = {}) =>
      statement({ dueDate: '2027-01-18', period: { from: '2026-11-29', to: '2026-12-28', closed: false }, installments: '0', commissions: '0', minimumPayment: '0', totalPayment: '875000', ...over });
    const NOTE = 'Este extracto cierra el 28 dic. Después de ese día se suman al pago mínimo las cuotas de tus compras que debas pagar el 18 ene 2027.';

    it('avisa cuándo cierra y qué se suma después; las cifras no cambian', () => {
      show({ statement: open() }, '2026-12-20');
      expect(within(extract()).getByText(NOTE)).toBeInTheDocument();
      expect(rows()).toEqual([
        ['Pago mínimo', '$0'],
        ['Pago total', '$875.000'],
      ]);
    });

    it('también avisa con un mínimo mayor que 0', () => {
      show({ overdue: '125000', statement: open({ installments: '125000', minimumPayment: '125000' }) }, '2026-12-20');
      expect(within(extract()).getByText(NOTE)).toBeInTheDocument();
      expect(rows()).toContainEqual(['Pago mínimo', '$125.000']);
    });

    it('ya cerrado, no dice nada', () => {
      show({ statement: open({ period: { from: '2026-11-29', to: '2026-12-28', closed: true } }) }, '2026-12-29');
      expect(within(extract()).getByText('Periodo 29 nov – 28 dic')).toBeInTheDocument();
      expect(within(extract()).queryByText(/cierra/)).toBeNull();
    });
  });

  it('sin corte no hay periodo', () => {
    show({ cutDay: null, statement: statement({ period: null }) });
    expect(within(extract()).getByText('Fecha límite 18 dic')).toBeInTheDocument();
    expect(within(extract()).queryByText(/Periodo|cierra/)).toBeNull();
  });

  it('sin nada que pagar no hay extracto ni botón de pagar', () => {
    show({ debt: '0', payable: false, statement: null });
    expect(screen.getByRole('heading', { name: 'Credito nu' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Extracto de Credito nu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pagar tarjeta Credito nu' })).toBeNull();
  });

  it('lo vencido se sigue avisando en la cabecera, aparte del extracto', () => {
    show({ overdue: '125000', statement: statement({ installments: '250000', minimumPayment: '255000' }) });
    const notice = screen.getByText(/Vencido/);
    expect(notice).toBeVisible();
    expect(notice).toHaveTextContent(/^Vencido \$125\.000$/);
    expect(screen.getByRole('heading', { name: 'Credito nu' }).parentElement).toContainElement(notice);
    expect(extract()).not.toContainElement(notice);
  });
});
