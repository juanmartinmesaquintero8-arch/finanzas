import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CardsApi } from '../lib/cards';
import { minimumChangeText, movedFeeText, periodText, type CutChangeApi, type CutChangePreview } from '../lib/cut-change';
import type { Account, CardView, FeeImpact } from '../lib/types';
import { CardsScreen } from './CardsScreen';

const TODAY = '2026-12-16';
const cop = (amount: string) => ({ amount, currency: 'COP' });
const accounts: Account[] = [{ id: 'bc', name: 'Banco Ejemplo', type: 'BANK', initialBalance: cop('0') }];
const NONE: FeeImpact = { lostCount: 0, lostAmount: '0', changedCount: 0 };

const card = (over: Partial<CardView> = {}): CardView => ({
  id: 'c1',
  name: 'Visa Ejemplo',
  dueDay: 15,
  cutDay: 1,
  paymentAccountId: 'bc',
  feeKind: 'NONE',
  feeAmount: null,
  rateBasis: null,
  rateText: null,
  monthlyRatePpm: 0,
  chargesInterest: false,
  debt: '0',
  purchases: [],
  pendingFees: [],
  lastPaidFeeMonth: null,
  overdue: '0',
  lastCardPayment: { id: 'x1', total: '100000', paidOn: '2026-12-15' },
  payable: false,
  nextDueDate: '2027-01-15',
  statement: null,
  ...over,
});

const preview: CutChangePreview = {
  before: { from: '2026-12-02', to: '2027-01-01', dueDate: '2027-01-15', minimumPayment: '250000' },
  after: { from: '2026-12-02', to: '2026-12-28', dueDate: '2027-01-15', minimumPayment: '230000' },
  minimumChange: '-20000',
  movedFees: [{ month: '2027-01', from: '2027-01-15', to: '2027-02-15' }],
  feeImpact: NONE,
};

function api(over: Partial<CardsApi & CutChangeApi> = {}): CardsApi & CutChangeApi {
  const ok = () => vi.fn().mockResolvedValue({ ok: true });
  return {
    createCard: ok(),
    updateCard: ok(),
    removeCard: ok(),
    addPurchase: ok(),
    updatePurchase: ok(),
    removePurchase: ok(),
    undoLastPayment: ok(),
    undoLastFee: ok(),
    paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '0', max: '0' }),
    previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'sin desglose' }),
    payCard: ok(),
    undoLastCardPayment: ok(),
    cardChangeImpact: vi.fn().mockResolvedValue(NONE),
    purchaseRemovalImpact: vi.fn().mockResolvedValue(NONE),
    purchaseChangeImpact: vi.fn().mockResolvedValue(NONE),
    previewAdjustment: vi.fn().mockResolvedValue({ ok: false, error: 'sin cálculo' }),
    adjustPurchase: ok(),
    removeAdjustment: ok(),
    statementDueDate: vi.fn(() => '2027-01-15'),
    checkRate: vi.fn(() => ({})),
    suggestFirstDueDate: vi.fn(() => '2027-01-15'),
    previewPurchase: vi.fn(),
    cutChangePreview: vi.fn().mockResolvedValue({ ok: true, preview }),
    ...over,
  };
}

describe('textos del cambio de corte', () => {
  it('periodo, pago mínimo y manejo que se mueve', () => {
    expect(periodText(preview.after, TODAY)).toBe('2 dic – 28 dic');
    expect(periodText(preview.before, TODAY)).toBe('2 dic 2026 – 1 ene 2027');
    expect(minimumChangeText(preview)).toBe('El pago mínimo baja $20.000.');
    expect(minimumChangeText({ ...preview, minimumChange: '5000' })).toBe('El pago mínimo sube $5.000.');
    expect(minimumChangeText({ ...preview, minimumChange: '0' })).toBe('El pago mínimo no cambia.');
    expect(movedFeeText(preview.movedFees[0]!, TODAY)).toBe('Manejo de enero 2027: pasa del 15 ene 2027 al 15 feb 2027.');
  });
});

describe('CardsScreen: cambiar el corte de una tarjeta con pagos', () => {
  async function changeCut(a: CardsApi & CutChangeApi) {
    render(<CardsScreen cards={[card()]} accounts={accounts} today={TODAY} api={a} />);
    await userEvent.click(screen.getByRole('button', { name: 'Editar tarjeta Visa Ejemplo' }));
    await userEvent.clear(await screen.findByLabelText('Día de corte'));
    await userEvent.type(screen.getByLabelText('Día de corte'), '28');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  }

  it('muestra el periodo nuevo, el pago mínimo y el manejo que se mueve antes de guardar', async () => {
    const a = api();
    await changeCut(a);
    const panel = await screen.findByRole('region', { name: 'Confirmar el nuevo día de corte' });
    expect(panel).toHaveTextContent('Los extractos que ya cortaron no cambian.');
    expect(panel).toHaveTextContent('Próximo extracto: 2 dic – 28 dic (antes 2 dic 2026 – 1 ene 2027).');
    expect(panel).toHaveTextContent('El pago mínimo baja $20.000.');
    expect(panel).toHaveTextContent('Manejo de enero 2027: pasa del 15 ene 2027 al 15 feb 2027.');
    expect(a.cutChangePreview).toHaveBeenCalledWith('c1', { name: 'Visa Ejemplo', dueDay: 15, cutDay: 28, paymentAccountId: 'bc', feeKind: 'NONE' });
    // El aviso de manejo del formulario no repite lo del corte: lo revisa con el corte de siempre.
    expect(a.cardChangeImpact).toHaveBeenCalledWith('c1', { name: 'Visa Ejemplo', dueDay: 15, cutDay: 1, paymentAccountId: 'bc', feeKind: 'NONE' });
    expect(a.updateCard).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Sí, cambiar el corte' }));
    expect(a.updateCard).toHaveBeenCalledWith('c1', { name: 'Visa Ejemplo', dueDay: 15, cutDay: 28, paymentAccountId: 'bc', feeKind: 'NONE' });
    expect(await screen.findByRole('button', { name: 'Agregar tarjeta' })).toBeInTheDocument();
  });

  it('«Volver» regresa al formulario con lo escrito, sin guardar', async () => {
    const a = api();
    await changeCut(a);
    await userEvent.click(await screen.findByRole('button', { name: 'Volver' }));
    expect(screen.getByLabelText('Día de corte')).toHaveValue('28');
    expect(a.updateCard).not.toHaveBeenCalled();
  });

  it('el foco va al título de la confirmación y, al volver, regresa a «Guardar cambios»', async () => {
    await changeCut(api());
    expect(await screen.findByRole('heading', { name: 'Cortar el día 28' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Volver' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar cambios' })).toHaveFocus());
  });

  it('si no se puede, el formulario muestra por qué y no guarda', async () => {
    const error = 'Con el corte nuevo, el pago del 2 ene 2027 ya no cuadra.';
    const a = api({ cutChangePreview: vi.fn().mockResolvedValue({ ok: false, error }), updateCard: vi.fn().mockResolvedValue({ ok: false, error }) });
    await changeCut(a);
    expect(await screen.findByText(error)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Confirmar el nuevo día de corte' })).toBeNull();
  });

  it('sin nada que confirmar (sin pagos) guarda como siempre', async () => {
    const a = api({ cutChangePreview: vi.fn().mockResolvedValue({ ok: true, preview: null }) });
    await changeCut(a);
    expect(a.cardChangeImpact).toHaveBeenCalledWith('c1', expect.objectContaining({ cutDay: 28 }));
    expect(a.updateCard).toHaveBeenCalled();
  });
});
