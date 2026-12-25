import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CARD_CHANGED, purchaseSplit, type CardsApi } from '../lib/cards';
import type { Account, CardPaymentInput, CardPaymentPreview, CardView, PurchaseView } from '../lib/types';
import { CardsScreen } from './CardsScreen';

// Pantalla «Pagar tarjeta»: un pago por tarjeta, desglose antes de confirmar, el adelanto y deshacer.

const TODAY = '2026-11-08';
const cop = (amount: string) => ({ amount, currency: 'COP' });
const accounts: Account[] = [
  { id: 'bc', name: 'Bancolombia', type: 'BANK', initialBalance: cop('0') },
  { id: 'nu', name: 'Nu', type: 'DIGITAL', initialBalance: cop('0') },
];

const purchase = (over: Partial<PurchaseView> = {}): PurchaseView => ({
  id: 'p1',
  cardId: 'c1',
  description: 'Nevera',
  category: 'Hogar',
  amount: '1200000',
  installments: 12,
  paidInstallments: 3,
  purchaseDate: '2026-08-02',
  firstDueDate: '2026-09-15',
  monthlyRatePpm: 20000,
  closedOn: null,
  dueDayAnchor: 15,
  paidCount: 3,
  installmentCount: 12,
  commission: '0',
  commissionOwed: '0',
  interestOwed: '0',
  interestOverdue: '0',
  locked: true,
  adjustedOn: null, adjustmentLock: null,
  next: { number: 4, dueDate: '2026-11-15', capital: '100000' },
  ...over,
});

const card = (over: Partial<CardView> = {}): CardView => ({
  id: 'c1',
  name: 'Visa Bancolombia',
  dueDay: 15,
  cutDay: 5,
  paymentAccountId: 'nu',
  feeKind: 'FIXED_MONTHLY',
  feeAmount: '18000',
  rateBasis: 'MV',
  rateText: '2',
  monthlyRatePpm: 20000,
  chargesInterest: true,
  debt: '900000',
  purchases: [purchase()],
  pendingFees: [{ month: '2026-10', dueDate: '2026-11-15', amount: '18000' }],
  lastPaidFeeMonth: '2026-09',
  overdue: '0',
  lastCardPayment: null,
  payable: true,
  nextDueDate: '2026-11-15',
  statement: {
    dueDate: '2026-11-15',
    period: { from: '2026-10-06', to: '2026-11-05', closed: true },
    installments: '100000',
    interest: '18000',
    fees: '18000',
    commissions: '0',
    advance: '0',
    minimumPayment: '136000',
    totalPayment: '936000',
  },
  ...over,
});

const preview = (over: Partial<CardPaymentPreview> = {}): CardPaymentPreview => ({
  total: '136000',
  max: '936000',
  fees: [{ month: '2026-10', amount: '18000' }],
  purchases: [
    { purchaseId: 'p1', description: 'Nevera', commission: '0', interest: '18000', capital: '100000', advanceCapital: '0', advanceDueDates: [], extra: '0', lowered: null, paidOff: false },
  ],
  pending: '0',
  dueSoon: null,
  signature: 'firma-exacta',
  ...over,
});

type PurchaseLine = CardPaymentPreview['purchases'][number];
const purchaseLine = (over: Partial<PurchaseLine>): PurchaseLine => ({
  purchaseId: 'p1',
  description: 'Nevera',
  commission: '0',
  interest: '0',
  capital: '0',
  advanceCapital: '0',
  advanceDueDates: [],
  extra: '0',
  lowered: null,
  paidOff: false,
  ...over,
});

/** Paga 336.000: lo del mes, 100.000 al pago siguiente y 100.000 que bajan las 10 cuotas que siguen a 90.000. */
const withAdvance = preview({
  total: '336000',
  purchases: [
    purchaseLine({ interest: '18000', capital: '100000', advanceCapital: '100000', advanceDueDates: ['2026-12-15'], extra: '100000', lowered: { count: 10, amount: '90000' } }),
  ],
  signature: 'firma-adelanto',
});

const shows = (p: CardPaymentPreview): Partial<CardsApi> => ({ previewCardPayment: vi.fn().mockResolvedValue({ ok: true, preview: p }) });

function api(over: Partial<CardsApi> = {}): CardsApi {
  const ok = () => vi.fn().mockResolvedValue({ ok: true });
  const none = { lostCount: 0, lostAmount: '0', changedCount: 0 };
  return {
    createCard: ok(),
    updateCard: ok(),
    removeCard: ok(),
    addPurchase: ok(),
    updatePurchase: ok(),
    removePurchase: ok(),
    undoLastPayment: ok(),
    undoLastFee: ok(),
    cardChangeImpact: vi.fn().mockResolvedValue(none),
    purchaseRemovalImpact: vi.fn().mockResolvedValue(none),
    purchaseChangeImpact: vi.fn().mockResolvedValue(none),
    previewAdjustment: vi.fn().mockResolvedValue({ ok: false, error: 'sin cálculo' }), adjustPurchase: ok(), removeAdjustment: ok(), statementDueDate: vi.fn(() => '2026-11-15'),
    checkRate: vi.fn(() => ({})),
    suggestFirstDueDate: vi.fn(() => '2026-12-15'),
    previewPurchase: vi.fn(() => ({ ok: false as const, error: 'no' })),
    paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '136000', max: '936000' }),
    previewCardPayment: vi.fn().mockResolvedValue({ ok: true, preview: preview() }),
    payCard: ok(),
    undoLastCardPayment: ok(),
    ...over,
  };
}

function setup(cards: CardView[] = [card()], over: Partial<CardsApi> = {}) {
  const a = api(over);
  render(<CardsScreen cards={cards} accounts={accounts} today={TODAY} api={a} />);
  return a;
}

async function openForm() {
  await userEvent.click(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' }));
  return screen.findByLabelText('¿Cuánto pagaste?');
}

async function review(amount: string) {
  const field = await openForm();
  await userEvent.type(field, amount);
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
  return screen.findByRole('heading', { name: /^Así se reparte tu pago de/ });
}

/** Una línea del desglose (el nombre va en negrita, así que el texto está partido en dos elementos). */
const line = (text: string) => (_: string, el: Element | null) => el?.tagName === 'LI' && el.textContent === text;

const paidIds = (a: CardsApi) => vi.mocked(a.payCard).mock.calls.map(([, input]) => (input as CardPaymentInput).paymentId);

describe('la tarjeta en la lista', () => {
  it('sin pagos nuevos: «Pagar tarjeta» en lugar de los botones por compra y por manejo; siguen los deshacer de antes', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' })).toHaveTextContent('Pagar tarjeta');
    expect(screen.queryByRole('button', { name: /^Pagar cuota/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Liquidar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Pagar manejo/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deshacer último pago: Nevera' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deshacer último pago de manejo de Visa Bancolombia' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deshacer último pago de la tarjeta/ })).toBeNull();
  });

  it('con pagos nuevos: solo «Deshacer último pago de la tarjeta»', () => {
    setup([card({ lastCardPayment: { id: 'pago-1', total: '324000', paidOn: '2026-11-05' } })]);
    expect(screen.queryByRole('button', { name: 'Deshacer último pago: Nevera' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Deshacer último pago de manejo/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deshacer último pago de la tarjeta Visa Bancolombia' })).toHaveTextContent('Deshacer último pago de la tarjeta');
  });

  it('dice lo vencido con el estilo de advertencia; sin nada vencido no lo dice', () => {
    setup([card({ overdue: '124000' })]);
    expect(screen.getByText('Vencido $124.000')).toBeInTheDocument();
  });

  it('sin nada vencido no aparece «Vencido»', () => {
    setup();
    expect(screen.queryByText(/^Vencido/)).toBeNull();
  });

  it('una cuota pagada en parte muestra solo lo que falta de su capital', () => {
    const partial = purchase({ paidCount: 1, installmentCount: 10, next: { number: 2, dueDate: '2026-11-15', capital: '74000' } });
    setup([card({ purchases: [partial] })]);
    expect(screen.getByText('Pagadas 1 · faltan 9')).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'cuota 2 de 10 · $74.000 el 15 nov')).toBeInTheDocument();
  });

  it('sin deuda ni manejo no ofrece pagar', () => {
    setup([card({ debt: '0', purchases: [], pendingFees: [], payable: false, statement: null })]);
    expect(screen.queryByRole('button', { name: /^Pagar tarjeta/ })).toBeNull();
  });

  it('solo un manejo futuro (después de la próxima fecha de pago): lo lista, pero no ofrece pagar', () => {
    setup([card({ debt: '0', purchases: [], pendingFees: [{ month: '2026-11', dueDate: '2026-12-15', amount: '18000' }], payable: false, statement: null })]);
    expect(screen.getByText('Manejo Visa Bancolombia (noviembre 2026)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pagar tarjeta/ })).toBeNull();
  });

  it('con algo por pagar ofrece «Pagar tarjeta»', () => {
    setup([card({ payable: true })]);
    expect(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' })).toBeInTheDocument();
  });
});

describe('formulario «Pagar tarjeta»', () => {
  const chips = () => within(screen.getByRole('group', { name: 'Opciones de pago' })).getAllByRole('button');
  const pressed = () => chips().filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent);

  it('abre con la cuenta de pago de la tarjeta, la fecha de hoy y ninguna opción elegida', async () => {
    const a = setup();
    const amount = await openForm();
    expect(a.paymentShortcuts).toHaveBeenCalledWith('c1', TODAY);
    await screen.findByRole('button', { name: 'Otro valor' });
    expect(amount).toHaveValue('');
    expect(pressed()).toEqual([]);
    expect(within(screen.getByRole('radiogroup', { name: 'Se pagó desde' })).getByRole('radio', { name: 'Nu' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Fecha del pago')).toHaveValue(TODAY);
  });

  it('tres opciones: Pago mínimo y Pago total llenan el monto; Otro valor lo borra y enfoca el campo', async () => {
    setup([card()], { paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '130000', max: '1005000' }) });
    const amount = await openForm();
    await userEvent.click(await screen.findByRole('button', { name: 'Pago mínimo $130.000' }));
    expect(amount).toHaveValue('130.000');
    expect(pressed()).toEqual(['Pago mínimo$130.000']);
    await userEvent.click(screen.getByRole('button', { name: 'Pago total $1.005.000' }));
    expect(amount).toHaveValue('1.005.000');
    expect(pressed()).toEqual(['Pago total$1.005.000']);
    expect(amount).not.toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Otro valor' }));
    expect(amount).toHaveValue('');
    expect(amount).toHaveFocus();
    expect(pressed()).toEqual(['Otro valor']);
    expect(chips()).toHaveLength(3);
  });

  it('con el teclado también: se elige con Enter o espacio y se sigue escribiendo en el campo', async () => {
    setup();
    const amount = await openForm();
    (await screen.findByRole('button', { name: 'Pago mínimo $136.000' })).focus();
    await userEvent.keyboard('{Enter}');
    expect(amount).toHaveValue('136.000');
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Otro valor' })).toHaveFocus();
    await userEvent.keyboard(' 50000');
    expect(amount).toHaveValue('50.000');
  });

  it('al corregir el monto, la opción deja de verse elegida', async () => {
    setup();
    const amount = await openForm();
    await userEvent.click(await screen.findByRole('button', { name: 'Pago mínimo $136.000' }));
    await userEvent.type(amount, '{Backspace}');
    expect(amount).toHaveValue('13.600');
    expect(pressed()).toEqual(['Otro valor']);
  });

  it('sin pago mínimo no se ofrece; quedan Pago total y Otro valor', async () => {
    setup([card()], { paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '0', max: '1005000' }) });
    await openForm();
    await screen.findByRole('button', { name: 'Pago total $1.005.000' });
    expect(chips().map((c) => c.textContent)).toEqual(['Pago total$1.005.000', 'Otro valor']);
  });

  it('si al cambiar la fecha el mínimo es otro, el monto escrito no cambia solo y ya no se ve elegido', async () => {
    setup([card()], {
      paymentShortcuts: vi.fn(async (_id: string, paidOn: string) => ({ ok: true as const, thisMonth: paidOn === TODAY ? '136000' : '118000', max: '936000' })),
    });
    const amount = await openForm();
    await userEvent.click(await screen.findByRole('button', { name: 'Pago mínimo $136.000' }));
    fireEvent.change(screen.getByLabelText('Fecha del pago'), { target: { value: '2026-11-01' } });
    await screen.findByRole('button', { name: 'Pago mínimo $118.000' });
    expect(amount).toHaveValue('136.000');
    expect(pressed()).toEqual([]);
  });

  describe('las opciones mientras llegan y cuando no se pueden dar', () => {
    const options = () => screen.getByRole('group', { name: 'Opciones de pago' });
    const BEFORE_LAST = 'La fecha del pago no puede ser anterior al último pago de esta tarjeta.';
    const GENERAL = 'No pudimos calcular las opciones de pago.';
    const good = { ok: true as const, thisMonth: '136000', max: '936000' };

    it('mientras llegan: las tres ya ocupan su lugar, sin cifras que tocar, y se puede escribir otro valor', async () => {
      let finish: (v: typeof good) => void = () => undefined;
      setup([card()], { paymentShortcuts: vi.fn(() => new Promise<typeof good>((r) => (finish = r))) });
      const amount = await openForm();
      expect(options()).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: 'Pago mínimo' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Pago total' })).toBeDisabled();
      expect(screen.queryByRole('alert')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Otro valor' }));
      expect(amount).toHaveFocus();
      await act(async () => finish(good));
      expect(options()).toHaveAttribute('aria-busy', 'false');
      expect(chips().map((c) => c.textContent)).toEqual(['Pago mínimo$136.000', 'Pago total$936.000', 'Otro valor']);
      expect(screen.getByRole('button', { name: 'Pago total $936.000' })).toBeEnabled();
    });

    it('fecha que no se permite: dice el motivo del servicio, deja escribir el monto y al corregir la fecha vuelven', async () => {
      setup([card()], { paymentShortcuts: vi.fn(async (_id: string, paidOn: string) => (paidOn === TODAY ? good : { ok: false as const, error: BEFORE_LAST })) });
      const amount = await openForm();
      await screen.findByRole('button', { name: 'Pago total $936.000' });
      const date = screen.getByLabelText('Fecha del pago');
      fireEvent.change(date, { target: { value: '2026-11-01' } });
      expect(await within(options()).findByRole('alert')).toHaveTextContent(BEFORE_LAST);
      expect(within(options()).queryAllByRole('button')).toEqual([]);
      await userEvent.type(amount, '50000');
      expect(amount).toHaveValue('50.000');
      expect(screen.getByRole('alert')).toHaveTextContent(BEFORE_LAST);
      fireEvent.change(date, { target: { value: TODAY } });
      expect(await screen.findByRole('button', { name: 'Pago total $936.000' })).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('si «Continuar» da el mismo motivo, no lo repite: lleva a donde ya está', async () => {
      const refused = { ok: false as const, error: BEFORE_LAST };
      const a = setup([card()], { paymentShortcuts: vi.fn().mockResolvedValue(refused), previewCardPayment: vi.fn().mockResolvedValue(refused) });
      const amount = await openForm();
      await screen.findByRole('alert');
      await userEvent.type(amount, '50000');
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      await vi.waitFor(() => expect(options()).toHaveFocus());
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(amount).not.toHaveAttribute('aria-invalid');
      expect(a.paymentShortcuts).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['el servicio no pudo leer', () => Promise.resolve({ ok: false as const, error: 'Ocurrió un error inesperado. Intenta de nuevo.', retry: true }), 'Ocurrió un error inesperado. Intenta de nuevo.'],
      ['la llamada falla', () => Promise.reject(new Error('sin base')), GENERAL],
    ])('%s: lo dice y «Reintentar» las vuelve a pedir sin perder el foco', async (_, fail, message) => {
      const a = setup([card()], { paymentShortcuts: vi.fn().mockImplementationOnce(fail).mockResolvedValue(good) });
      await openForm();
      expect(await within(options()).findByRole('alert')).toHaveTextContent(message);
      await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      expect(await screen.findByRole('button', { name: 'Pago mínimo $136.000' })).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(options()).toHaveFocus();
      expect(a.paymentShortcuts).toHaveBeenCalledTimes(2);
    });

    it('nada que pagar en esa fecha, o sin fecha: lo dice sin tono de error', async () => {
      setup([card()], { paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '0', max: '0' }) });
      await openForm();
      expect(await within(options()).findByText('En esta fecha no hay nada que pagar.')).toBeInTheDocument();
      expect(within(options()).queryAllByRole('button')).toEqual([]);
      fireEvent.change(screen.getByLabelText('Fecha del pago'), { target: { value: '' } });
      expect(within(options()).getByText('Elige la fecha del pago para ver las opciones.')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('mientras se escribe el año la fecha está sin completar: no avisa ni pide opciones; completa y no permitida sí dice el motivo', async () => {
      const OUT_OF_RANGE = 'La fecha debe estar entre el año 2000 y el 2100.';
      const a = setup([card()], { paymentShortcuts: vi.fn(async (_id: string, paidOn: string) => (paidOn === TODAY ? good : { ok: false as const, error: paidOn === '2101-04-10' ? OUT_OF_RANGE : BEFORE_LAST })) });
      await openForm();
      await screen.findByRole('button', { name: 'Pago total $936.000' });
      const date = screen.getByLabelText('Fecha del pago');
      for (const partial of ['0002-04-10', '0020-04-10', '0202-04-10']) {
        fireEvent.change(date, { target: { value: partial } });
        expect(await within(options()).findByText('Elige la fecha del pago para ver las opciones.')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).toBeNull();
      }
      expect(a.paymentShortcuts).toHaveBeenCalledTimes(1);
      fireEvent.change(date, { target: { value: '2000-04-10' } });
      expect(await within(options()).findByRole('alert')).toHaveTextContent(BEFORE_LAST);
      fireEvent.change(date, { target: { value: '2101-04-10' } });
      await vi.waitFor(() => expect(within(options()).getByRole('alert')).toHaveTextContent(OUT_OF_RANGE));
    });

    it('si el servicio rechaza el monto, las opciones se piden otra vez: «Pago total» no ofrece un valor viejo junto al máximo nuevo', async () => {
      const paymentShortcuts = vi.fn().mockResolvedValueOnce({ ok: true, thisMonth: '136000', max: '1200000' }).mockResolvedValue({ ok: true, thisMonth: '0', max: '900000' });
      setup([card()], { paymentShortcuts, previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'El máximo que puedes pagar es $900.000.' }) });
      await openForm();
      await userEvent.click(await screen.findByRole('button', { name: 'Pago total $1.200.000' }));
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      expect(await screen.findByRole('button', { name: 'Pago total $900.000' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pago total $1.200.000' })).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('El máximo que puedes pagar es $900.000.');
      expect(pressed()).toEqual([]);
    });
  });

  it('un desglose que llega después de cambiar el monto se descarta: nunca se confirma un valor viejo', async () => {
    let finish: (v: { ok: true; preview: CardPaymentPreview }) => void = () => undefined;
    const a = setup([card()], { previewCardPayment: vi.fn(() => new Promise<{ ok: true; preview: CardPaymentPreview }>((r) => (finish = r))) });
    const amount = await openForm();
    await userEvent.type(amount, '136000');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.getByRole('button', { name: 'Calculando…' })).toBeDisabled();
    await userEvent.type(amount, '0');
    await act(async () => finish({ ok: true, preview: preview() }));
    expect(amount).toHaveValue('1.360.000');
    expect(screen.queryByRole('heading', { name: /^Así se reparte/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled();
    expect(a.payCard).not.toHaveBeenCalled();
  });

  it.each([
    ['la fecha', () => fireEvent.change(screen.getByLabelText('Fecha del pago'), { target: { value: '2026-11-01' } }), { amount: '136000', paidOn: '2026-11-01', fromAccountId: 'nu' }],
    ['la cuenta', () => fireEvent.click(screen.getByRole('radio', { name: 'Bancolombia' })), { amount: '136000', paidOn: TODAY, fromAccountId: 'bc' }],
  ])('un desglose que llega después de cambiar %s se descarta, y el siguiente se pide con lo nuevo', async (_, change, input) => {
    let finish: (v: { ok: true; preview: CardPaymentPreview }) => void = () => undefined;
    const a = setup([card()], { previewCardPayment: vi.fn(() => new Promise<{ ok: true; preview: CardPaymentPreview }>((r) => (finish = r))) });
    await userEvent.type(await openForm(), '136000');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    change();
    await act(async () => finish({ ok: true, preview: preview() }));
    expect(screen.queryByRole('heading', { name: /^Así se reparte/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(a.previewCardPayment).toHaveBeenLastCalledWith('c1', input);
  });

  it('el aviso de un monto rechazado se quita al elegir otro', async () => {
    setup([card()], { previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'El máximo que puedes pagar es $936.000.' }) });
    const amount = await openForm();
    await userEvent.type(amount, '999999');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El máximo que puedes pagar es $936.000.');
    await userEvent.click(screen.getByRole('button', { name: 'Pago total $936.000' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(amount).not.toHaveAttribute('aria-invalid');
  });

  it('cambiar la fecha recalcula los atajos a ese día', async () => {
    const a = setup();
    await openForm();
    const date = screen.getByLabelText('Fecha del pago');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-11-01');
    await vi.waitFor(() => expect(a.paymentShortcuts).toHaveBeenLastCalledWith('c1', '2026-11-01'));
  });

  it('valida con los mensajes del servicio y no avanza', async () => {
    const previewCardPayment = vi.fn().mockResolvedValue({ ok: false, error: 'El pago debe ser mayor que cero.' });
    setup([card()], { previewCardPayment });
    await openForm();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(previewCardPayment).toHaveBeenCalledWith('c1', { amount: '0', paidOn: TODAY, fromAccountId: 'nu' });
    expect(await screen.findByRole('alert')).toHaveTextContent('El pago debe ser mayor que cero.');
    expect(screen.getByLabelText('¿Cuánto pagaste?')).toBeInTheDocument();
  });

  it('el máximo y la fecha también los dice el servicio', async () => {
    setup([card()], { previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'La fecha del pago no puede ser anterior al último pago de esta tarjeta.' }) });
    await openForm();
    await userEvent.type(screen.getByLabelText('¿Cuánto pagaste?'), '1000');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha del pago no puede ser anterior al último pago de esta tarjeta.');
  });

  it('sin cuenta elegida lo pide antes de calcular', async () => {
    const a = setup([card({ paymentAccountId: 'borrada' })]);
    await openForm();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Elige la cuenta y la fecha del pago.');
    expect(a.previewCardPayment).not.toHaveBeenCalled();
  });

  it('el paymentId no cambia en un doble toque ni al reintentar, y sí después de un pago exitoso', async () => {
    let finish: (v: { ok: true }) => void = () => undefined;
    const payCard = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'No pudimos guardar. Intenta de nuevo.' })
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue({ ok: true });
    const a = setup([card()], { payCard });
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos guardar. Intenta de nuevo.');
    await userEvent.dblClick(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    finish({ ok: true });
    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument();
    expect(payCard).toHaveBeenCalledTimes(2);
    const [first, retry] = paidIds(a);
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(retry).toBe(first);

    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    await screen.findByText('Pago registrado.');
    expect(paidIds(a)[2]).not.toBe(first);
  });

  it('cancelar vuelve a la lista sin pagar', async () => {
    const a = setup();
    await openForm();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' })).toBeInTheDocument();
    expect(a.payCard).not.toHaveBeenCalled();
  });
});

describe('desglose antes de confirmar', () => {
  it('pago exacto: el reparto por manejo y por compra, sin adelanto', async () => {
    setup();
    expect(await review('136000')).toHaveTextContent('Así se reparte tu pago de $136.000');
    expect(screen.getByText('Desde Nu, el 8 nov')).toBeInTheDocument();
    expect(screen.getByText(line('Manejo octubre 2026: $18.000'))).toBeInTheDocument();
    expect(screen.getByText(line('Nevera: $100.000 de capital y $18.000 de intereses'))).toBeInTheDocument();
    expect(screen.queryByText(/adelanto/)).toBeNull();
    expect(screen.queryByText(/^Queda vencido/)).toBeNull();
    expect(screen.queryByText(/^Te faltan/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Corregir' })).toBeInTheDocument();
  });

  it('A: lo del periodo que falta, con su fecha', async () => {
    setup([card()], { previewCardPayment: vi.fn().mockResolvedValue({ ok: true, preview: preview({ total: '50000', fees: [], dueSoon: { amount: '74000', dueDate: '2026-11-15' } }) }) });
    await review('50000');
    expect(screen.getByText('Te faltan $74.000 que vencen el 15 nov. Si no los pagas antes, quedan vencidos y el interés del próximo mes sube un poco.')).toBeInTheDocument();
    expect(screen.queryByText(/^Queda vencido/)).toBeNull();
  });

  it('B: lo vencido que queda y lo del periodo que falta, los dos avisos', async () => {
    setup([card()], {
      previewCardPayment: vi.fn().mockResolvedValue({ ok: true, preview: preview({ total: '100000', fees: [], pending: '24000', dueSoon: { amount: '122000', dueDate: '2026-11-15' } }) }),
    });
    await review('100000');
    expect(screen.getByText('Queda vencido $24.000. Sigue vencido y el interés del próximo mes sube un poco.')).toBeInTheDocument();
    expect(screen.getByText('Te faltan $122.000 que vencen el 15 nov. Si no los pagas antes, quedan vencidos y el interés del próximo mes sube un poco.')).toBeInTheDocument();
  });

  it('la compra que queda pagada lo dice en su línea', async () => {
    const paid = preview({ total: '918000', fees: [], purchases: [purchaseLine({ interest: '18000', capital: '900000', paidOff: true })] });
    setup([card()], { previewCardPayment: vi.fn().mockResolvedValue({ ok: true, preview: paid }) });
    await review('918000');
    expect(screen.getByText(line('Nevera: $900.000 de capital y $18.000 de intereses. Nevera queda pagada.'))).toBeInTheDocument();
  });

  it('el desglose no pregunta nada y dice, en la línea de la compra, lo del pago siguiente y cuánto bajan sus cuotas', async () => {
    setup([card()], shows(withAdvance));
    await review('336000');
    expect(
      screen.getByText(line('Nevera: $100.000 de capital y $18.000 de intereses. $100.000 al pago del 15 dic. $100.000 bajan tus cuotas siguientes: quedan 10 de $90.000.')),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sí, registrar el pago', 'Corregir']);
  });

  it('cada compra dice solo las partes que recibe, sin ceros ni «y» sueltas', async () => {
    const purchases = [
      purchaseLine({ purchaseId: 'a', description: 'Todo', capital: '125000', interest: '24000', commission: '5000' }),
      purchaseLine({ purchaseId: 'b', description: 'Sin interés', capital: '125000', commission: '5000' }),
      purchaseLine({ purchaseId: 'c', description: 'Solo comisión', commission: '3000' }),
      purchaseLine({ purchaseId: 'd', description: 'Solo interés', interest: '1200', paidOff: true }),
      purchaseLine({ purchaseId: 'e', description: 'Cargos', interest: '1200', commission: '3000' }),
      purchaseLine({ purchaseId: 'f', description: 'Solo capital', capital: '40000', paidOff: true }),
      purchaseLine({ purchaseId: 'g', description: 'Adelantada', advanceCapital: '70000', advanceDueDates: ['2026-12-15'] }),
      purchaseLine({ purchaseId: 'h', description: 'Pagada y con cargos', capital: '1000000', interest: '20000', commission: '5000', paidOff: true }),
    ];
    setup([card()], shows(preview({ fees: [], purchases })));
    await review('1422400');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Todo: $125.000 de capital, $24.000 de intereses y $5.000 de comisión',
      'Sin interés: $125.000 de capital y $5.000 de comisión',
      'Solo comisión: $3.000 de comisión',
      'Solo interés: $1.200 de intereses. Solo interés queda pagada.',
      'Cargos: $1.200 de intereses y $3.000 de comisión',
      'Solo capital: $40.000 de capital. Solo capital queda pagada.',
      'Adelantada: $70.000 al pago del 15 dic.',
      'Pagada y con cargos: $1.000.000 de capital, $20.000 de intereses y $5.000 de comisión. Pagada y con cargos queda pagada.',
    ]);
    expect(screen.queryByText(/adelanto/)).toBeNull();
  });

  it('un pago que solo baja cuotas lo dice en la línea de su compra; con una sola cuota, «queda 1»', async () => {
    const only = purchaseLine({ extra: '70000', lowered: { count: 1, amount: '30000' } });
    setup([card()], shows(preview({ total: '70000', fees: [], purchases: [only] })));
    await review('70000');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Nevera: $70.000 bajan tus cuotas siguientes: queda 1 de $30.000.']);
  });

  it('lo que se ve suma el pago: manejo + cada compra + adelanto', async () => {
    const all = preview({
      total: '504000',
      fees: [{ month: '2026-10', amount: '18000' }],
      purchases: [
        purchaseLine({ capital: '100000', interest: '24000', commission: '5000', advanceCapital: '100000', advanceDueDates: ['2026-12-15'], extra: '50000', lowered: { count: 9, amount: '94445' } }),
        purchaseLine({ purchaseId: 'p2', description: 'Sofá', capital: '100000', commission: '7000', advanceCapital: '100000', advanceDueDates: ['2026-12-15'] }),
      ],
    });
    setup([card()], shows(all));
    const heading = await review('504000');
    // «quedan 9 de $94.445» dice cómo quedan las cuotas: no es parte del pago.
    const texts = screen.getAllByRole('listitem').map((el) => el.textContent!.replace(/: quedan? \d+ de \$[\d.]+/g, ''));
    const figures = texts.flatMap((t) => t.match(/\$[\d.]+/g)!.map((f) => Number(f.replace(/\D/g, ''))));
    expect(figures).toEqual([18000, 100000, 24000, 5000, 100000, 50000, 100000, 7000, 100000]);
    expect(figures.reduce((a, b) => a + b, 0)).toBe(504000);
    expect(heading).toHaveTextContent('Así se reparte tu pago de $504.000');
  });

  it('si la tarjeta cambió al confirmar, recalcula el desglose y lo muestra con el aviso', async () => {
    const changed = preview({ fees: [], purchases: [purchaseLine({ interest: '20000', capital: '116000' })], signature: 'firma-nueva' });
    const previewCardPayment = vi.fn().mockResolvedValueOnce({ ok: true, preview: preview() }).mockResolvedValueOnce({ ok: true, preview: changed });
    const payCard = vi.fn().mockResolvedValueOnce({ ok: false, error: CARD_CHANGED }).mockResolvedValue({ ok: true });
    const a = setup([card()], { previewCardPayment, payCard });
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(await screen.findByText(line('Nevera: $116.000 de capital y $20.000 de intereses'))).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(CARD_CHANGED);
    expect(previewCardPayment).toHaveBeenLastCalledWith('c1', { amount: '136000', paidOn: TODAY, fromAccountId: 'nu' });
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(payCard).toHaveBeenLastCalledWith('c1', expect.objectContaining({ expected: 'firma-nueva' }));
    const [first, second] = paidIds(a);
    expect(second).toBe(first);
  });

  it('si la tarjeta cambió y se toca «Corregir», las opciones traen los valores nuevos y el aviso viejo no vuelve', async () => {
    const paymentShortcuts = vi.fn().mockResolvedValueOnce({ ok: true, thisMonth: '136000', max: '936000' }).mockResolvedValue({ ok: true, thisMonth: '118000', max: '800000' });
    setup([card()], { paymentShortcuts, payCard: vi.fn().mockResolvedValue({ ok: false, error: CARD_CHANGED }) });
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(CARD_CHANGED);
    await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pago mínimo $118.000' }));
    expect(screen.getByLabelText('¿Cuánto pagaste?')).toHaveValue('118.000');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: /^Así se reparte/ });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('si la tarjeta cambió y el monto ya no se puede pagar, vuelve al formulario con el motivo', async () => {
    const tooMuch = 'El máximo que puedes pagar es $100.000.';
    const previewCardPayment = vi.fn().mockResolvedValueOnce({ ok: true, preview: preview() }).mockResolvedValue({ ok: false, error: tooMuch });
    setup([card()], { previewCardPayment, payCard: vi.fn().mockResolvedValue({ ok: false, error: CARD_CHANGED }) });
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(tooMuch);
    expect(screen.getByLabelText('¿Cuánto pagaste?')).toHaveFocus();
  });

  it('el foco va al título del desglose al abrirlo y vuelve al monto con «Corregir»', async () => {
    setup();
    const heading = await review('136000');
    expect(heading).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
    expect(screen.getByLabelText('¿Cuánto pagaste?')).toHaveFocus();
  });

  it('el error del monto queda unido al campo', async () => {
    setup([card()], { previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'El pago debe ser mayor que cero.' }) });
    const amount = await openForm();
    expect(amount).not.toHaveAttribute('aria-invalid');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('alert');
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(amount).toHaveAccessibleDescription('El pago debe ser mayor que cero.');
  });

  it('lo confirmado es exactamente lo mostrado: mismo monto, fecha, cuenta y la firma del desglose, nada más', async () => {
    const a = setup([card()], shows(withAdvance));
    const amount = await openForm();
    await userEvent.type(amount, '336000');
    await userEvent.click(screen.getByRole('radio', { name: 'Bancolombia' }));
    fireEvent.change(screen.getByLabelText('Fecha del pago'), { target: { value: '2026-11-05' } });
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    const heading = await screen.findByRole('heading', { name: 'Así se reparte tu pago de $336.000' });
    expect(screen.getByText('Desde Bancolombia, el 5 nov')).toBeInTheDocument();
    expect(heading).toHaveAccessibleDescription('Desde Bancolombia, el 5 nov');
    const shown = { amount: '336000', paidOn: '2026-11-05', fromAccountId: 'bc' };
    expect(a.previewCardPayment).toHaveBeenCalledExactlyOnceWith('c1', shown);
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(vi.mocked(a.payCard).mock.calls).toEqual([['c1', { ...shown, paymentId: expect.any(String), expected: 'firma-adelanto' }]]);
  });

  it('el pago mínimo se confirma con sus mismos valores', async () => {
    const a = setup();
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(a.payCard).toHaveBeenCalledWith('c1', { amount: '136000', paidOn: TODAY, fromAccountId: 'nu', paymentId: expect.any(String), expected: 'firma-exacta' });
  });

  it('«Corregir» vuelve al formulario con lo escrito', async () => {
    setup();
    await review('136000');
    await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
    expect(screen.getByLabelText('¿Cuánto pagaste?')).toHaveValue('136.000');
  });
});

describe('lo que va al pago siguiente, en la línea de la compra', () => {
  const adv = (advanceCapital: string, ...advanceDueDates: string[]) => purchaseLine({ advanceCapital, advanceDueDates });
  const text = (p: PurchaseLine, today: string) => purchaseSplit(p, today)?.text ?? null;

  it('una fecha: al pago de ese día; varias: a los pagos desde la primera; sin nada no hay línea', () => {
    expect(text(adv('250000', '2027-01-18'), '2026-12-01')).toBe('$250.000 al pago del 18 ene.');
    expect(text(adv('250000', '2027-01-18', '2027-02-18'), '2026-12-01')).toBe('$250.000 a los pagos desde el 18 ene.');
    expect(text(adv('0'), '2026-12-01')).toBeNull();
  });

  it('lleva el año solo si el día y el mes se prestan a confusión', () => {
    expect(text(adv('1000', '2027-11-30'), '2026-12-01')).toBe('$1.000 al pago del 30 nov.');
    expect(text(adv('1000', '2027-12-01'), '2026-12-01')).toBe('$1.000 al pago del 1 dic 2027.');
    // Un pago registrado con fecha vieja puede adelantar una cuota que ya pasó.
    expect(text(adv('1000', '2026-12-18'), '2027-01-05')).toBe('$1.000 al pago del 18 dic 2026.');
  });
});

describe('deshacer el último pago de la tarjeta', () => {
  it('pide confirmación con el valor y la fecha, y deshace ese pago', async () => {
    const a = setup([card({ lastCardPayment: { id: 'pago-1', total: '324000', paidOn: '2026-11-05' } })]);
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer último pago de la tarjeta Visa Bancolombia' }));
    expect(screen.getByText('Se borra el pago de $324.000 del 5 nov y su dinero vuelve a la cuenta. Las cuotas que cubrió vuelven a quedar pendientes.')).toBeInTheDocument();
    expect(a.undoLastCardPayment).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sí, deshacer' }));
    expect(a.undoLastCardPayment).toHaveBeenCalledWith('c1', { paymentId: 'pago-1' });
  });

  it('«Volver» cierra la confirmación sin deshacer', async () => {
    const a = setup([card({ lastCardPayment: { id: 'pago-1', total: '324000', paidOn: '2026-11-05' } })]);
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer último pago de la tarjeta Visa Bancolombia' }));
    await userEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(a.undoLastCardPayment).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Deshacer último pago de la tarjeta Visa Bancolombia' })).toBeInTheDocument();
  });
});
