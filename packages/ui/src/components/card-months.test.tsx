import { act, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardMonthLineView, CardMonthPaymentView, CardMonthsView, CardMonthView } from '../lib/card-months';
import type { CardsApi } from '../lib/cards';
import type { Account, CardView } from '../lib/types';
import { CardsScreen } from './CardsScreen';

// «Próximos meses»: se abre desde una tarjeta, se calcula al abrir y vuelve a la lista donde estaba.

const TODAY = '2026-12-18';
const accounts: Account[] = [{ id: 'b1', name: 'Banco Uno', type: 'BANK', initialBalance: { amount: '0', currency: 'COP' } }];
const card = (id: string, name: string): CardView => ({
  id, name, dueDay: 18, cutDay: 28, paymentAccountId: 'b1', feeKind: 'NONE', feeAmount: null, rateBasis: null, rateText: null,
  monthlyRatePpm: 0, chargesInterest: false, debt: '0', purchases: [], pendingFees: [], lastPaidFeeMonth: null, overdue: '0', lastCardPayment: null,
  payable: false, statement: null, nextDueDate: '2027-01-18',
});
const AZUL = card('c1', 'Visa Azul');
const ROJA = card('c2', 'Roja');

const capital = (description: string, number: number, count: number, amount: string, dueDate: string): CardMonthLineView => ({ kind: 'CAPITAL', amount, overdue: false, dueDate, description, installment: { number, count }, feeMonth: null });
const interest = (amount: string, overdue = false): CardMonthLineView => ({ kind: 'INTEREST', amount, overdue, dueDate: null, description: null, installment: null, feeMonth: null });
const payment = (cardId: string, dueDate: string, total: string, lines: CardMonthLineView[], over: Partial<CardMonthPaymentView> = {}): CardMonthPaymentView => ({ cardId, dueDate, total, overdue: '0', notInMinimum: '0', lines, ...over });
const month = (key: string, total: string, barPct: number, payments: CardMonthPaymentView[], overdue = '0'): CardMonthView => ({ month: key, total, overdue, barPct, payments });

const azulEne = payment('c1', '2027-01-18', '184500', [capital('Silla', 1, 2, '180000', '2027-01-18'), interest('4500')]);
const azulFeb = payment('c1', '2027-02-18', '115000', [capital('Silla', 2, 2, '115000', '2027-02-18')]);
const rojaEne = payment('c2', '2027-01-05', '63000', [capital('Libros', 3, 3, '63000', '2027-01-05')]);
const view = (over: Partial<CardMonthsView> = {}): CardMonthsView => ({
  all: [month('2027-01', '300000', 100, [rojaEne, azulEne]), month('2027-02', '115000', 38.3, [azulFeb])],
  byCard: new Map([
    ['c1', [month('2027-01', '184500', 100, [azulEne]), month('2027-02', '115000', 62.3, [azulFeb])]],
    ['c2', [month('2027-01', '63000', 100, [rojaEne])]],
  ]),
  unchecked: [],
  ...over,
});

const show = (cards: CardView[], loadMonths?: () => Promise<CardMonthsView>) =>
  render(<CardsScreen cards={cards} accounts={accounts} today={TODAY} api={{} as CardsApi} loadMonths={loadMonths} />);
const open = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Próximos meses de ${name}` }));
  return screen.findByRole('region', { name: 'Próximos meses' });
};
const bar = (name: string) => screen.getByRole('button', { name });
const rows = (list: HTMLElement) => within(list).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => vi.restoreAllMocks());

describe('abrir «Próximos meses»', () => {
  it('sin el cálculo (la versión web) no hay botón; con él, no se calcula nada hasta abrir', async () => {
    const { unmount } = show([AZUL]);
    expect(screen.queryByRole('button', { name: /Próximos meses/ })).toBeNull();
    unmount();
    const load = vi.fn().mockResolvedValue(view());
    show([AZUL], load);
    expect(load).not.toHaveBeenCalled();
    await open('Visa Azul');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('empieza en el primer mes de esa tarjeta, con su fecha, su valor y sus líneas; siempre dice que es un estimado', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view()));
    const region = await open('Visa Azul');
    expect(screen.getByRole('heading', { name: 'Próximos meses' })).toHaveFocus();
    expect(await screen.findByRole('heading', { name: 'Enero · pagas hasta el 18 ene' })).toBeInTheDocument();
    expect(region).toHaveTextContent('Más o menos $184.500');
    expect(region).toHaveTextContent('Es un estimado: no cuenta lo que compres después');
    expect(rows(screen.getByRole('list', { name: 'Qué incluye' }))).toEqual(['Sillacuota 1 de 2$180.000', 'Intereses (estimado)$4.500']);
    expect(bar('Enero, más o menos $184.500')).toHaveAttribute('aria-pressed', 'true');
    expect(bar('Febrero, más o menos $115.000')).toHaveAttribute('aria-pressed', 'false');
  });

  it('con una sola tarjeta no hay selector', async () => {
    show([AZUL], vi.fn().mockResolvedValue(view()));
    await open('Visa Azul');
    await screen.findByText('Más o menos $184.500');
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});

describe('cambiar de mes y de tarjeta', () => {
  it('tocar una barra muestra ese mes', async () => {
    show([AZUL], vi.fn().mockResolvedValue(view()));
    await open('Visa Azul');
    await userEvent.click(await screen.findByRole('button', { name: /^Febrero/ }));
    expect(screen.getByRole('heading', { name: 'Febrero · pagas hasta el 18 feb' })).toBeInTheDocument();
    expect(screen.getByText('Más o menos $115.000')).toBeInTheDocument();
    expect(bar('Febrero, más o menos $115.000')).toHaveAttribute('aria-pressed', 'true');
  });

  it('con el teclado: una sola parada, y las flechas, Inicio y Fin recorren los meses', async () => {
    show([AZUL], vi.fn().mockResolvedValue(view()));
    await open('Visa Azul');
    const january = await screen.findByRole('button', { name: /^Enero/ });
    const february = screen.getByRole('button', { name: /^Febrero/ });
    expect([january.tabIndex, february.tabIndex]).toEqual([0, -1]);
    january.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(february).toHaveFocus();
    expect(february).toHaveAttribute('aria-pressed', 'true');
    await userEvent.keyboard('{ArrowRight}');
    expect(february).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(january).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(february).toHaveFocus();
  });

  it('«Todas» suma las tarjetas y las separa, cada una con su fecha y su subtotal', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view()));
    const region = await open('Visa Azul');
    await userEvent.click(await screen.findByRole('radio', { name: 'Todas' }));
    expect(screen.getByRole('heading', { name: 'Enero' })).toBeInTheDocument();
    expect(region).toHaveTextContent('Más o menos $300.000');
    const roja = screen.getByRole('group', { name: 'Roja' });
    expect(roja).toHaveTextContent('Pagas hasta el 5 ene');
    expect(roja).toHaveTextContent('$63.000');
    expect(rows(within(roja).getByRole('list'))).toEqual(['Libroscuota 3 de 3$63.000']);
    expect(screen.getByRole('group', { name: 'Visa Azul' })).toHaveTextContent('Pagas hasta el 18 ene');
  });

  it('al cambiar de tarjeta sigue en el mismo mes, si esa tarjeta lo tiene', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view()));
    await open('Visa Azul');
    await userEvent.click(await screen.findByRole('button', { name: /^Febrero/ }));
    await userEvent.click(screen.getByRole('radio', { name: 'Todas' }));
    expect(screen.getByRole('heading', { name: 'Febrero' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Roja' }));
    expect(screen.getByRole('heading', { name: 'Enero · pagas hasta el 5 ene' })).toBeInTheDocument();
  });
});

describe('avisos', () => {
  it('lo vencido se dice con su valor, y también lo que el pago mínimo aún no trae', async () => {
    const late = payment('c1', '2027-01-18', '184500', [{ ...capital('Silla', 1, 2, '40000', '2026-12-10'), overdue: true }, interest('2000', true), capital('Silla', 2, 2, '142500', '2027-01-18')], { overdue: '42000', notInMinimum: '142500' });
    show([AZUL], vi.fn().mockResolvedValue(view({ byCard: new Map([['c1', [month('2027-01', '184500', 100, [late], '42000')]]]) })));
    const region = await open('Visa Azul');
    expect(await screen.findByText('Incluye lo vencido: $42.000')).toBeInTheDocument();
    expect(region).toHaveTextContent('cuota 1 de 2, venció el 10 dic');
    expect(region).toHaveTextContent('Intereses vencidos');
    expect(region).toHaveTextContent('Este mes suma $142.500 más que el pago mínimo que muestra la tarjeta.');
    expect(region).not.toHaveTextContent('extracto');
    expect(bar('Enero, más o menos $184.500, incluye $42.000 vencidos')).toBeInTheDocument();
  });

  it('en una tarjeta con manejo solo en los meses de uso, un mes sin manejo explica por qué', async () => {
    const movement = { ...card('c1', 'Visa Azul'), feeKind: 'ON_MOVEMENT' as const, feeAmount: '9900' };
    const withFee = payment('c1', '2027-01-18', '194400', [capital('Silla', 1, 2, '184500', '2027-01-18'), { kind: 'FEE', amount: '9900', overdue: false, dueDate: '2027-01-18', description: null, installment: null, feeMonth: '2026-12' }]);
    const months = [month('2027-01', '194400', 100, [withFee]), month('2027-02', '115000', 59.2, [azulFeb])];
    show([movement, ROJA], vi.fn().mockResolvedValue(view({ all: months, byCard: new Map([['c1', months]]) })));
    const note = 'El manejo de esta tarjeta solo se cobra los meses en que la usas: aquí no se cuentan compras futuras.';
    const region = await open('Visa Azul');
    await screen.findByText('Más o menos $194.400');
    expect(region).not.toHaveTextContent(note);
    await userEvent.click(bar('Febrero, más o menos $115.000'));
    expect(region).toHaveTextContent(note);
    await userEvent.click(screen.getByRole('radio', { name: 'Todas' }));
    expect(within(screen.getByRole('group', { name: 'Visa Azul' })).getByText(note)).toBeInTheDocument();
  });

  it('un mes sin pagos lo dice', async () => {
    show([AZUL], vi.fn().mockResolvedValue(view({ byCard: new Map([['c1', [month('2027-01', '184500', 100, [azulEne]), month('2027-02', '0', 0, []), month('2027-03', '1', 1, [azulFeb])]]]) })));
    await open('Visa Azul');
    await userEvent.click(await screen.findByRole('button', { name: 'Febrero, sin pagos' }));
    expect(screen.getByText('No tienes pagos este mes.')).toBeInTheDocument();
  });

  it('sin pagos pendientes lo dice, en una tarjeta y en todas', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view({ all: [], byCard: new Map([['c1', []], ['c2', []]]) })));
    await open('Visa Azul');
    expect(await screen.findByText('No tienes pagos pendientes en esta tarjeta.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Todas' }));
    expect(screen.getByText('No tienes pagos pendientes en tus tarjetas.')).toBeInTheDocument();
  });

  it('una tarjeta que no se pudo calcular se nombra y no esconde las demás', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view({ all: [month('2027-01', '63000', 100, [rojaEne])], byCard: new Map([['c2', [month('2027-01', '63000', 100, [rojaEne])]]]), unchecked: ['c1'] })));
    const region = await open('Visa Azul');
    expect(await screen.findByText('No pudimos calcular los próximos meses de Visa Azul.')).toBeInTheDocument();
    expect(region).not.toHaveTextContent('Más o menos');
    await userEvent.click(screen.getByRole('radio', { name: 'Todas' }));
    expect(screen.getByText('No pudimos calcular los próximos meses de Visa Azul: no está en esta suma.')).toBeInTheDocument();
    expect(region).toHaveTextContent('Más o menos $63.000');
    await userEvent.click(screen.getByRole('radio', { name: 'Roja' }));
    expect(region).not.toHaveTextContent('No pudimos');
  });

  it('si se calcula dos veces, gana el cálculo más nuevo aunque el viejo termine después', async () => {
    const pending: ((v: CardMonthsView) => void)[] = [];
    const load = vi.fn(() => new Promise<CardMonthsView>((resolve) => pending.push(resolve)));
    // En modo estricto React monta dos veces: dos cálculos en vuelo.
    render(<StrictMode><CardsScreen cards={[AZUL]} accounts={accounts} today={TODAY} api={{} as CardsApi} loadMonths={load} /></StrictMode>);
    await open('Visa Azul');
    expect(load).toHaveBeenCalledTimes(2);
    const old = view({ byCard: new Map([['c1', [month('2027-01', '99000', 100, [payment('c1', '2027-01-18', '99000', [capital('Silla', 1, 1, '99000', '2027-01-18')])])]]]) });
    await act(async () => pending[1]!(view()));
    await act(async () => pending[0]!(old));
    expect(screen.getByText('Más o menos $184.500')).toBeInTheDocument();
    expect(screen.queryByText('Más o menos $99.000')).toBeNull();
  });

  it('si el cálculo falla, lo dice y deja reintentar', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('sin datos')).mockResolvedValue(view());
    show([AZUL], load);
    await open('Visa Azul');
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos calcular tus próximos meses.');
    await userEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    expect(await screen.findByText('Más o menos $184.500')).toBeInTheDocument();
  });
});

describe('volver', () => {
  it('«Volver» regresa a la lista en el mismo punto y al mismo botón', async () => {
    show([AZUL, ROJA], vi.fn().mockResolvedValue(view()));
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(730);
    await open('Roja');
    await userEvent.click(screen.getByRole('button', { name: 'Volver a Tarjetas' }));
    const button = await screen.findByRole('button', { name: 'Próximos meses de Roja' });
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 730);
    expect(button).toHaveFocus();
  });

  it('el botón «atrás» del celular cierra la vista en vez de salir de Tarjetas', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    show([AZUL], vi.fn().mockResolvedValue(view()));
    await open('Visa Azul');
    expect(push).toHaveBeenCalledTimes(1);
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Próximos meses' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Próximos meses de Visa Azul' })).toBeInTheDocument();
  });
});
