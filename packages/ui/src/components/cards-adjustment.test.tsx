import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { validateAdjustmentForm, type AdjustmentFormValues, type CardsApi } from '../lib/cards';
import type { Account, AdjustmentPreview, CardView, PurchaseView } from '../lib/types';
import { CardsScreen } from './CardsScreen';
import { followingDueDate } from './StatementAdjustForm';

const TODAY = '2026-12-02';
const cop = (amount: string) => ({ amount, currency: 'COP' });
const accounts: Account[] = [{ id: 'bc', name: 'Bancolombia', type: 'BANK', initialBalance: cop('0') }];
const none = { lostCount: 0, lostAmount: '0', changedCount: 0 };

const purchase = (over: Partial<PurchaseView> = {}): PurchaseView => ({
  id: 'p1', cardId: 'c1', description: 'Avance', category: null, amount: '600000', installments: 6, paidInstallments: 0, purchaseDate: '2026-07-05', firstDueDate: '2026-08-18',
  monthlyRatePpm: 20000, closedOn: null, dueDayAnchor: 18, paidCount: 3, installmentCount: 6, commission: '0', commissionOwed: '0', interestOwed: '0', interestOverdue: '0',
  locked: true, adjustedOn: null, adjustmentLock: null, next: { number: 4, dueDate: '2026-12-18', capital: '100000' }, ...over,
});
const card = (over: Partial<CardView> = {}): CardView => ({
  id: 'c1', name: 'Visa', dueDay: 18, cutDay: 28, paymentAccountId: 'bc', feeKind: 'NONE', feeAmount: null, rateBasis: 'MV', rateText: '2', monthlyRatePpm: 20000, chargesInterest: true, debt: '300000',
  purchases: [purchase()], pendingFees: [], lastPaidFeeMonth: null, overdue: '0', lastCardPayment: null, payable: false, statement: null, nextDueDate: '2026-12-18', ...over,
});

const preview: AdjustmentPreview = { dueDate: '2026-12-18', before: { minimum: '106000', debt: '300000' }, after: { minimum: '9000', debt: '260000' } };

function api(over: Partial<CardsApi> = {}): CardsApi {
  const ok = () => vi.fn().mockResolvedValue({ ok: true });
  return {
    createCard: ok(), updateCard: ok(), removeCard: ok(), addPurchase: ok(), updatePurchase: ok(), removePurchase: ok(), undoLastPayment: ok(), undoLastFee: ok(),
    paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '0', max: '0' }), previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'sin desglose' }), payCard: ok(), undoLastCardPayment: ok(),
    previewAdjustment: vi.fn().mockResolvedValue({ ok: true, preview }), adjustPurchase: ok(), removeAdjustment: ok(), statementDueDate: vi.fn(() => '2026-12-18'),
    checkRate: vi.fn(() => ({})), suggestFirstDueDate: vi.fn(() => null), previewPurchase: vi.fn(),
    cardChangeImpact: vi.fn().mockResolvedValue(none), purchaseRemovalImpact: vi.fn().mockResolvedValue(none), purchaseChangeImpact: vi.fn().mockResolvedValue(none),
    ...over,
  };
}

const values = (over: Partial<AdjustmentFormValues> = {}): AdjustmentFormValues => ({
  capitalText: '0', interestText: '9.000', balanceText: '260.000', remainingText: '3', nextDueDate: '2027-01-18', dueDate: '2026-12-18', ...over,
});

describe('validación de cuadrar con el extracto', () => {
  it('la siguiente cuota sugerida es un mes después, en el día de pago (o el último del mes)', () => {
    expect(followingDueDate('2026-12-18', 18)).toBe('2027-01-18');
    expect(followingDueDate('2027-01-31', 31)).toBe('2027-02-28');
    expect(followingDueDate('2027-02-28', 31)).toBe('2027-03-31');
  });

  it('convierte lo escrito en pesos enteros', () => {
    expect(validateAdjustmentForm(values())).toEqual({ ok: true, value: { capital: '0', interest: '9000', balance: '260000', remaining: 3, nextDueDate: '2027-01-18' } });
  });

  it('sin saldo no hay cuotas: vacío vale 0', () => {
    expect(validateAdjustmentForm(values({ capitalText: '100.000', balanceText: '0', remainingText: '' }))).toMatchObject({ ok: true, value: { remaining: 0 } });
    expect(validateAdjustmentForm(values({ balanceText: '0', remainingText: '2' }))).toEqual({ ok: false, errors: { remaining: 'Si no queda saldo, no quedan cuotas: escribe 0.' } });
  });

  it('cada campo dice qué falta', () => {
    const result = validateAdjustmentForm(values({ capitalText: '', interestText: '', balanceText: '', remainingText: '', nextDueDate: '2026-12-18' }));
    expect(result).toEqual({
      ok: false,
      errors: {
        capital: 'Escribe el capital que cobra el extracto (0 si no cobra).',
        interest: 'Escribe los intereses que cobra el extracto (0 si no cobra).',
        balance: 'Escribe el saldo que queda (0 si no queda).',
        nextDueDate: 'La siguiente cuota va después de la fecha límite.',
      },
    });
    expect(validateAdjustmentForm(values({ remainingText: '0' }))).toEqual({ ok: false, errors: { remaining: 'Las cuotas que faltan van de 1 a 72.' } });
    expect(validateAdjustmentForm(values({ remainingText: '73' }))).toEqual({ ok: false, errors: { remaining: 'Las cuotas que faltan van de 1 a 72.' } });
  });
});

describe('cuadrar una compra desde la lista', () => {
  it('abre el formulario con la fecha límite, muestra el antes y el después y guarda lo que se confirmó', async () => {
    const user = userEvent.setup();
    const calls = api();
    render(<CardsScreen cards={[card()]} accounts={accounts} today={TODAY} api={calls} />);
    await user.click(screen.getByRole('button', { name: 'Cuadrar con el extracto: Avance' }));

    const form = await screen.findByRole('form', { name: 'Cuadrar Avance con el extracto' });
    expect(within(form).getByText('Fecha límite del extracto: 18 dic')).toBeInTheDocument();
    expect(within(form).getByLabelText('Fecha de la siguiente cuota')).toHaveValue('2027-01-18');
    expect(within(form).getByLabelText('Fecha de la siguiente cuota')).toHaveAttribute('min', '2026-12-19');
    await user.type(within(form).getByLabelText('Capital que cobra este extracto'), '0');
    await user.type(within(form).getByLabelText('Intereses que cobra este extracto'), '9000');
    await user.type(within(form).getByLabelText('Saldo que queda después'), '260000');
    await user.type(within(form).getByLabelText('Cuotas que faltan'), '3');
    await user.click(within(form).getByRole('button', { name: 'Ver antes y después' }));

    const input = { capital: '0', interest: '9000', balance: '260000', remaining: 3, nextDueDate: '2027-01-18' };
    expect(calls.previewAdjustment).toHaveBeenCalledWith('p1', input);
    const confirm = await screen.findByRole('region', { name: 'Confirmar cuadre de Avance' });
    const minimum = within(confirm).getByRole('row', { name: /pago mínimo/i });
    expect(minimum).toHaveTextContent('$106.000');
    expect(minimum).toHaveTextContent('$9.000');
    expect(within(confirm).getByRole('row', { name: /deuda/i })).toHaveTextContent('$260.000');
    await user.click(within(confirm).getByRole('button', { name: 'Sí, cuadrar la compra' }));
    expect(calls.adjustPurchase).toHaveBeenCalledWith('p1', input);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agregar compra en Visa' })).toBeInTheDocument());
  });

  it('la fecha límite del formulario la da el servicio al abrirlo, aunque la lista se haya cargado ayer', async () => {
    const user = userEvent.setup();
    const calls = api({ statementDueDate: vi.fn(() => '2027-01-18') });
    render(<CardsScreen cards={[card({ nextDueDate: '2026-12-18' })]} accounts={accounts} today={TODAY} api={calls} />);
    await user.click(screen.getByRole('button', { name: 'Cuadrar con el extracto: Avance' }));
    const form = await screen.findByRole('form', { name: 'Cuadrar Avance con el extracto' });
    expect(calls.statementDueDate).toHaveBeenCalledWith(18);
    expect(within(form).getByText('Fecha límite del extracto: 18 ene 2027')).toBeInTheDocument();
    expect(within(form).getByLabelText('Fecha de la siguiente cuota')).toHaveValue('2027-02-18');
  });

  it('si el servicio no puede calcular, lo dice en el formulario y no confirma nada', async () => {
    const user = userEvent.setup();
    const calls = api({ previewAdjustment: vi.fn().mockResolvedValue({ ok: false, error: 'La siguiente cuota debe ser después de la fecha límite' }) });
    render(<CardsScreen cards={[card()]} accounts={accounts} today={TODAY} api={calls} />);
    await user.click(screen.getByRole('button', { name: 'Cuadrar con el extracto: Avance' }));
    const form = await screen.findByRole('form', { name: 'Cuadrar Avance con el extracto' });
    for (const label of ['Capital que cobra este extracto', 'Intereses que cobra este extracto', 'Saldo que queda después']) await user.type(within(form).getByLabelText(label), '1');
    await user.type(within(form).getByLabelText('Cuotas que faltan'), '1');
    await user.click(within(form).getByRole('button', { name: 'Ver antes y después' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('La siguiente cuota debe ser después de la fecha límite');
    expect(calls.adjustPurchase).not.toHaveBeenCalled();
  });

  it('una compra cuadrada dice cuándo y deja quitar el ajuste con una confirmación en la fila', async () => {
    const user = userEvent.setup();
    const calls = api();
    render(<CardsScreen cards={[card({ purchases: [purchase({ adjustedOn: '2026-12-02', paidInstallments: 2 })] })]} accounts={accounts} today={TODAY} api={calls} />);
    expect(screen.getByText('Cuadrada con el extracto el 2 dic')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Deshacer último pago: Avance/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Quitar ajuste: Avance' }));
    const panel = screen.getByRole('group', { name: 'Quitar ajuste de Avance' });
    expect(panel).toHaveTextContent('vuelve a las cuotas que tenía antes de cuadrarla');
    await user.click(within(panel).getByRole('button', { name: 'Sí, quitar ajuste' }));
    expect(calls.removeAdjustment).toHaveBeenCalledWith('p1');
  });

  it('si un pago posterior al ajuste bloquea volver a cuadrar o quitar el ajuste, la fila lo dice antes de tocar nada', () => {
    const lock = 'Después de cuadrarla, esta compra recibió pagos de la tarjeta (el primero, el 10 dic). Para volver a cuadrarla o quitar el ajuste, primero deshaz esos pagos con «Deshacer último pago de la tarjeta».';
    render(<CardsScreen cards={[card({ purchases: [purchase({ adjustedOn: '2026-12-02', adjustmentLock: lock })] })]} accounts={accounts} today={TODAY} api={api()} />);
    expect(screen.getByText(lock)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cuadrar con el extracto/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Quitar ajuste/ })).not.toBeInTheDocument();
  });

  it('una compra liquidada no se cuadra', () => {
    render(<CardsScreen cards={[card({ purchases: [purchase({ closedOn: '2026-11-01', next: null })] })]} accounts={accounts} today={TODAY} api={api()} />);
    expect(screen.queryByRole('button', { name: /Cuadrar con el extracto/ })).not.toBeInTheDocument();
  });
});
