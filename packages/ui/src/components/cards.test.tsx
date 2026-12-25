import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { feeLooksTooHigh, purchaseSummary, validateCardForm, validatePurchaseForm, type CardFormValues, type CardsApi, type PurchaseFormValues } from '../lib/cards';
import { addMonthsISO, formatDueDate } from '../lib/format';
import type { Account, CardView, FeeImpact, Projection, PurchasePreview, PurchaseView } from '../lib/types';
import { CardDebtStat } from './CardDebtStat';
import { CardForm } from './CardForm';
import { CardsScreen } from './CardsScreen';
import { PurchaseForm } from './PurchaseForm';
import { ScheduledKindSwitch } from './ScheduledKindSwitch';
import { UpcomingCommitments } from './UpcomingCommitments';

const TODAY = '2026-11-08';
const cop = (amount: string) => ({ amount, currency: 'COP' });
const accounts: Account[] = [
  { id: 'bc', name: 'Bancolombia', type: 'BANK', initialBalance: cop('0') },
  { id: 'nu', name: 'Nu', type: 'DIGITAL', initialBalance: cop('0') },
];

const installment = (number: number, dueDate: string, total: string, capital = '100000', interest = '24000') => ({ number, dueDate, capital, interest, total });

const preview12: PurchasePreview = {
  totalCount: 12,
  remainingCount: 12,
  installments: Array.from({ length: 12 }, (_, i) => installment(i + 1, i === 0 ? '2026-12-15' : `2027-${String(i).padStart(2, '0')}-15`, String(124000 - i * 2000))),
  totalInterest: '156000',
  totalToPay: '1356000',
  commission: '0',
  settledCommission: '0',
};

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
  next: { number: 4, dueDate: '2026-12-15', capital: '100000' },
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
  pendingFees: [{ month: '2026-11', dueDate: '2026-12-15', amount: '18000' }],
  lastPaidFeeMonth: null,
  overdue: '0',
  lastCardPayment: null,
  payable: true,
  nextDueDate: '2026-11-15',
  // Hoy no toca pagar nada: la cuota 4 y el manejo vencen el 15 de diciembre.
  statement: { dueDate: '2026-11-15', period: { from: '2026-10-06', to: '2026-11-05', closed: true }, installments: '0', interest: '0', fees: '0', commissions: '0', advance: '0', minimumPayment: '0', totalPayment: '900000' },
  ...over,
});

function api(over: Partial<CardsApi> = {}): CardsApi {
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
    paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '0', max: '0' }), previewCardPayment: vi.fn().mockResolvedValue({ ok: false, error: 'sin desglose' }), payCard: ok(), undoLastCardPayment: ok(),
    cardChangeImpact: vi.fn().mockResolvedValue({ lostCount: 0, lostAmount: '0', changedCount: 0 }),
    purchaseRemovalImpact: vi.fn().mockResolvedValue({ lostCount: 0, lostAmount: '0', changedCount: 0 }),
    purchaseChangeImpact: vi.fn().mockResolvedValue({ lostCount: 0, lostAmount: '0', changedCount: 0 }),
    previewAdjustment: vi.fn().mockResolvedValue({ ok: false, error: 'sin cálculo' }), adjustPurchase: ok(), removeAdjustment: ok(), statementDueDate: vi.fn(() => '2026-11-15'),
    checkRate: vi.fn((text: string) => (text === '5' ? { warning: true } : text === '11' ? { error: 'La tasa M.V. no puede superar 10 %' } : {})),
    suggestFirstDueDate: vi.fn((_card: { dueDay: number }, date: string) => (date ? '2026-12-15' : null)),
    previewPurchase: vi.fn(() => ({ ok: true as const, preview: preview12 })),
    ...over,
  };
}

const RATE_ZERO = 'La tasa debe ser mayor que 0. Si no cobra intereses, elige "Sin intereses".';

describe('selector y piezas de Inicio', () => {
  it('Gastos | Ingresos | Tarjetas, con la activa marcada', () => {
    render(<ScheduledKindSwitch active="cards" expensesHref="/p" incomesHref="/p?tipo=ingresos" cardsHref="/p?tipo=tarjetas" />);
    expect(screen.getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('href', '/p?tipo=tarjetas');
    expect(screen.getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('link', { name: 'Gastos' })).not.toHaveAttribute('aria-current');
  });

  it('sin enlace de tarjetas el selector sigue como antes', () => {
    render(<ScheduledKindSwitch active="expenses" expensesHref="/p" incomesHref="/p?tipo=ingresos" />);
    expect(screen.queryByRole('link', { name: 'Tarjetas' })).toBeNull();
  });

  it('dos cuotas vencidas de la misma compra en la misma fecha no repiten clave', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const base = { scheduledExpenseId: 'p1', accountId: 'a', date: '2026-11-08', amount: cop('1') };
    const commitments: Projection['commitments'] = [
      { ...base, description: 'Nevera (cuota 1/12)' },
      { ...base, description: 'Nevera (cuota 2/12)' },
    ];
    render(<UpcomingCommitments commitments={commitments} accountNames={new Map()} />);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('Deuda total en tarjetas', () => {
    render(<CardDebtStat debt="1800000" />);
    expect(screen.getByText('Deuda total en tarjetas')).toBeInTheDocument();
    expect(screen.getByText('$1.800.000')).toBeInTheDocument();
  });
});

describe('textos de fechas y resumen', () => {
  it('la fecha lleva el año solo si no es el de hoy', () => {
    expect(formatDueDate('2026-12-15', TODAY)).toBe('15 dic');
    expect(formatDueDate('2027-11-15', TODAY)).toBe('15 nov 2027');
  });

  /** Vista previa con esos capitales, uno por mes desde el 15 de diciembre; el total es la suma de sus partes. */
  const preview = (capitals: number[], over: { interest?: number; commission?: number; settled?: number; totalCount?: number } = {}): PurchasePreview => {
    const { interest = 0, commission = 0, settled = 0, totalCount = capitals.length } = over;
    const paid = totalCount - capitals.length;
    return {
      totalCount,
      remainingCount: capitals.length,
      // El interés de cada cuota va en `total`: si el texto lo usara, se notaría.
      installments: capitals.map((capital, i) => installment(paid + i + 1, addMonthsISO('2026-12-15', i), String(capital + 999), String(capital), '999')),
      totalInterest: String(interest),
      totalToPay: String(capitals.reduce((sum, c) => sum + c, 0) + interest + commission),
      commission: String(commission),
      settledCommission: String(settled),
    };
  };
  const equal = (n: number, capital: number) => Array.from({ length: n }, () => capital);

  it('resumen de 12 cuotas con el texto exacto', () => {
    expect(purchaseSummary(preview12, TODAY)).toBe('Vas a pagar 12 cuotas de $100.000: la primera el 15 dic y la última el 15 nov 2027. Intereses estimados: $156.000, se cobran aparte cada mes. Total a pagar: $1.356.000.');
  });

  it('el avance de Nu: 8 × $125.000 y $5.000 en la primera fecha', () => {
    const rows = Array.from({ length: 8 }, (_, i) => installment(i + 1, addMonthsISO('2026-12-18', i), '125000', '125000', '0'));
    expect(purchaseSummary({ totalCount: 8, remainingCount: 8, installments: rows, totalInterest: '0', totalToPay: '1005000', commission: '5000', settledCommission: '0' }, '2026-12-01'))
      .toBe('Vas a pagar 8 cuotas de $125.000: la primera el 18 dic y la última el 18 jul 2027. Comisión: $5.000 con la primera cuota. Total a pagar: $1.005.000.');
  });

  it.each([
    ['una cuota', preview([50000]), 'Vas a pagar 1 cuota de $50.000 el 15 dic. Total a pagar: $50.000.'],
    ['una cuota con comisión e intereses', preview([50000], { interest: 1000, commission: 5000 }), 'Vas a pagar 1 cuota de $50.000 el 15 dic. Comisión: $5.000 con esa cuota. Intereses estimados: $1.000, se cobran aparte. Total a pagar: $56.000.'],
    ['iguales con intereses y comisión', preview(equal(3, 100000), { interest: 12000, commission: 5000 }), 'Vas a pagar 3 cuotas de $100.000: la primera el 15 dic y la última el 15 feb 2027. Comisión: $5.000 con la primera cuota. Intereses estimados: $12.000, se cobran aparte cada mes. Total a pagar: $317.000.'],
    ['la primera lleva los pesos que sobran', preview([33334, 33333, 33333]), 'Vas a pagar 3 cuotas: la primera de $33.334 el 15 dic y 2 de $33.333 hasta el 15 feb 2027. Total a pagar: $100.000.'],
    ['la primera distinta, con intereses y comisión', preview([33334, 33333, 33333], { interest: 4000, commission: 5000 }), 'Vas a pagar 3 cuotas: la primera de $33.334 el 15 dic y 2 de $33.333 hasta el 15 feb 2027. Comisión: $5.000 con la primera cuota. Intereses estimados: $4.000, se cobran aparte cada mes. Total a pagar: $109.000.'],
    ['dos cuotas distintas', preview([50001, 50000]), 'Vas a pagar 2 cuotas: la primera de $50.001 el 15 dic y la última de $50.000 el 15 ene 2027. Total a pagar: $100.001.'],
    ['faltan dos', preview(equal(2, 100000), { totalCount: 12, interest: 6000 }), 'Te faltan 2 de 12 cuotas. La próxima: $100.000 el 15 dic. La última: $100.000 el 15 ene 2027. Intereses por pagar: $6.000. Total por pagar: $206.000.'],
    ['falta una', preview([100000], { totalCount: 12, interest: 2000 }), 'Te falta 1 de 12 cuotas: $100.000 el 15 dic. Intereses por pagar: $2.000. Total por pagar: $102.000.'],
    ['faltan dos, con la comisión ya pagada', preview(equal(2, 125000), { totalCount: 8, settled: 5000 }), 'Te faltan 2 de 8 cuotas. La próxima: $125.000 el 15 dic. La última: $125.000 el 15 ene 2027. Total por pagar: $250.000. La comisión de $5.000 se da por pagada.'],
    ['falta una, con la comisión ya pagada', preview([125000], { totalCount: 8, settled: 7500 }), 'Te falta 1 de 8 cuotas: $125.000 el 15 dic. Total por pagar: $125.000. La comisión de $7.500 se da por pagada.'],
    ['no falta ninguna, con la comisión ya pagada', preview([], { totalCount: 8, settled: 5000 }), 'Ya tienes pagadas las 8 cuotas. No queda nada por pagar. La comisión de $5.000 se da por pagada.'],
    ['no falta ninguna', preview([], { totalCount: 12 }), 'Ya tienes pagadas las 12 cuotas. No queda nada por pagar.'],
  ])('%s: solo capital en cada cuota, y lo demás aparte', (_, p, text) => {
    expect(purchaseSummary(p, TODAY)).toBe(text);
  });
});

describe('validación del formulario de tarjeta', () => {
  const values = (over: Partial<CardFormValues> = {}): CardFormValues => ({ name: 'Visa', dueDayText: '15', cutDayText: '5', cutRequired: true, paymentAccountId: 'bc', feeKind: 'NONE', feeAmountText: '', hasInterest: false, rateBasis: 'MV', rateText: '', ...over });
  const check = () => ({});

  it('errores con el texto exacto', () => {
    const r = validateCardForm(values({ name: ' ', dueDayText: '32', paymentAccountId: '', feeKind: 'ON_MOVEMENT', feeAmountText: '0', hasInterest: true, rateText: '0,00' }), check);
    expect(r).toEqual({
      ok: false,
      errors: {
        name: 'Escribe el nombre de la tarjeta.',
        dueDay: 'El día de pago va de 1 a 31.',
        account: 'Elige la cuenta desde la que pagas.',
        feeAmount: 'Escribe cuánto cobra de manejo.',
        rate: RATE_ZERO,
      },
    });
    expect(validateCardForm(values({ dueDayText: '0' }), check)).toMatchObject({ errors: { dueDay: 'El día de pago va de 1 a 31.' } });
    expect(validateCardForm(values({ dueDayText: '1,5' }), check)).toMatchObject({ errors: { dueDay: 'El día de pago va de 1 a 31.' } });
    expect(validateCardForm(values({ hasInterest: true, rateText: '' }), check)).toMatchObject({ errors: { rate: RATE_ZERO } });
  });

  it('muestra el error de la tasa que da la revisión', () => {
    expect(validateCardForm(values({ hasInterest: true, rateText: '11' }), () => ({ error: 'Muy alta' }))).toMatchObject({ errors: { rate: 'Muy alta' } });
  });

  it('solo envía el manejo y la tasa si aplican', () => {
    expect(validateCardForm(values({ feeAmountText: '5.000', rateText: '2' }), check)).toEqual({
      ok: true,
      value: { name: 'Visa', dueDay: 15, cutDay: 5, paymentAccountId: 'bc', feeKind: 'NONE' },
    });
    expect(validateCardForm(values({ feeKind: 'FIXED_MONTHLY', feeAmountText: '18.000', hasInterest: true, rateBasis: 'EA', rateText: '26,82' }), check)).toEqual({
      ok: true,
      value: { name: 'Visa', dueDay: 15, cutDay: 5, paymentAccountId: 'bc', feeKind: 'FIXED_MONTHLY', feeAmount: '18000', rateBasis: 'EA', rateText: '26,82' },
    });
  });
});

describe('validación del formulario de compra', () => {
  const values = (over: Partial<PurchaseFormValues> = {}): PurchaseFormValues => ({
    cardId: 'c1', description: 'Nevera', amountText: '1.200.000', installmentsChoice: '12', otherInstallmentsText: '', purchaseDate: '2026-11-02', firstDueDate: '2026-12-15', category: '', paidText: '', withoutInterest: false, isAdvance: false, commissionText: '5.000', ...over,
  });

  it('errores por campo', () => {
    const r = validatePurchaseForm(values({ cardId: '', description: '', amountText: '', installmentsChoice: 'Otro', otherInstallmentsText: '73', purchaseDate: '', firstDueDate: '' }));
    expect(r).toEqual({
      ok: false,
      errors: {
        card: 'Elige la tarjeta.',
        description: 'Escribe qué compraste.',
        amount: 'Escribe un monto mayor a cero.',
        installments: 'El número de cuotas va de 1 a 72.',
        purchaseDate: 'Elige la fecha de la compra.',
        firstDueDate: 'Elige la fecha de la primera cuota.',
      },
    });
    expect(validatePurchaseForm(values({ firstDueDate: '2026-10-01' }))).toMatchObject({ errors: { firstDueDate: 'La primera cuota no puede ser antes de la compra.' } });
    expect(validatePurchaseForm(values({ paidText: '13' }))).toMatchObject({ errors: { paid: 'Las cuotas ya pagadas no pueden ser más que el total de cuotas.' } });
  });

  it('arma la entrada con enteros y opcionales', () => {
    expect(validatePurchaseForm(values({ category: ' Hogar ', paidText: '3', withoutInterest: true }))).toEqual({
      ok: true,
      value: { cardId: 'c1', description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-11-02', firstDueDate: '2026-12-15', category: 'Hogar', paidInstallments: 3, withoutInterest: true },
    });
    expect(validatePurchaseForm(values({ installmentsChoice: 'Otro', otherInstallmentsText: '48' }))).toMatchObject({ value: { installments: 48 } });
  });

  it('la comisión solo va si es un avance', () => {
    const plain = validatePurchaseForm(values());
    expect(plain.ok && 'commission' in plain.value).toBe(false);
    expect(validatePurchaseForm(values({ commissionText: '' }))).toMatchObject({ ok: true });
    expect(validatePurchaseForm(values({ isAdvance: true }))).toMatchObject({ ok: true, value: { commission: '5000' } });
  });

  it('comisión vacía es un error; en 0 vale como sin comisión; hasta el monto se acepta', () => {
    expect(validatePurchaseForm(values({ isAdvance: true, commissionText: ' ' }))).toEqual({ ok: false, errors: { commission: 'Escribe la comisión del avance.' } });
    expect(validatePurchaseForm(values({ isAdvance: true, commissionText: '0' }))).toMatchObject({ ok: true, value: { commission: '0' } });
    expect(validatePurchaseForm(values({ isAdvance: true, amountText: '4.000', commissionText: '4.000' }))).toMatchObject({ ok: true, value: { commission: '4000' } });
    expect(validatePurchaseForm(values({ isAdvance: true, amountText: '4.999' }))).toEqual({ ok: false, errors: { commission: 'La comisión no puede ser mayor que el monto.' } });
  });

  it('sin monto, la comisión no agrega un segundo error', () => {
    expect(validatePurchaseForm(values({ isAdvance: true, amountText: '' }))).toEqual({ ok: false, errors: { amount: 'Escribe un monto mayor a cero.' } });
  });
});

describe('CardForm', () => {
  const setup = (over: Partial<CardsApi> = {}, props: Partial<Parameters<typeof CardForm>[0]> = {}) => {
    const a = api(over);
    render(<CardForm accounts={accounts} checkRate={a.checkRate} onSubmit={a.createCard} onDone={vi.fn()} onCancel={vi.fn()} {...props} />);
    return a;
  };

  it('el monto y la tasa solo aparecen si aplican, con sus ayudas', async () => {
    setup();
    expect(screen.queryByLabelText(/^Valor/)).toBeNull();
    expect(screen.queryByLabelText('Tasa')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Tipo de tasa' })).toBeNull();
    expect(screen.getByText('Algunos bancos cobran el manejo únicamente en los meses en que haces una compra. Elige esto si tu banco te lo cobra así.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Solo los meses que uso la tarjeta' }));
    expect(screen.getByLabelText('Valor de la cuota de manejo por mes con compras')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Con intereses' }));
    expect(screen.getByRole('radio', { name: 'Mensual (M.V.)' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Anual (E.A.)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Tasa')).toBeInTheDocument();
    expect(screen.getByText('%')).toBeInTheDocument();
    expect(screen.getByText('Búscala en tu extracto. Si ves "M.V." es la tasa de cada mes; si ves "E.A." es la del año completo. Pon la que tengas y nosotros la convertimos.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Ej: Visa Bancolombia')).toBe(screen.getByLabelText('Nombre'));
  });

  it('la advertencia de tasa no bloquea y envía los datos', async () => {
    const a = setup();
    await userEvent.type(screen.getByLabelText('Nombre'), 'Visa');
    await userEvent.type(screen.getByLabelText('Día en que pagas'), '15');
    await userEvent.type(screen.getByLabelText('Día de corte'), '5');
    await userEvent.click(screen.getByRole('radio', { name: 'Bancolombia' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Con intereses' }));
    await userEvent.type(screen.getByLabelText('Tasa'), '5');
    expect(await screen.findByText('Esa tasa parece muy alta. Revisa que no sea la anual puesta como mensual.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar tarjeta' }));
    expect(a.createCard).toHaveBeenCalledWith({ name: 'Visa', dueDay: 15, cutDay: 5, paymentAccountId: 'bc', feeKind: 'NONE', rateBasis: 'MV', rateText: '5' });
  });

  describe('cuota de manejo: aclaración y aviso de valor alto', () => {
    const WARN = 'Ese valor parece muy alto para una cuota de manejo. Revisa que no sea el cupo de la tarjeta.';
    const MONTHLY = {
      kind: 'FIXED_MONTHLY' as const,
      option: 'Todos los meses',
      label: 'Valor mensual de la cuota de manejo',
      help: 'Es lo que el banco te cobra cada mes por tener la tarjeta. No es el cupo de la tarjeta.',
    };
    const ON_USE = {
      kind: 'ON_MOVEMENT' as const,
      option: 'Solo los meses que uso la tarjeta',
      label: 'Valor de la cuota de manejo por mes con compras',
      help: 'Es lo que el banco te cobra en los meses en que haces una compra. No es el cupo de la tarjeta.',
    };
    const KINDS = [MONTHLY, ON_USE];
    const choose = (option: string) => userEvent.click(screen.getByRole('radio', { name: option }));

    it.each(KINDS)('al crear, $option dice qué valor se escribe', async ({ option, label, help }) => {
      setup();
      await choose(option);
      expect(screen.getByLabelText(label)).toHaveAccessibleDescription(help);
      expect(screen.queryByLabelText('Monto')).toBeNull();
    });

    it.each(KINDS)('al editar, $option trae su texto, y el aviso si el valor guardado es alto', ({ kind, label, help }) => {
      setup({}, { card: card({ feeKind: kind, feeAmount: '1000000' }), onSubmit: vi.fn() });
      const input = screen.getByLabelText(label);
      expect(input).toHaveValue('1.000.000');
      expect(screen.getByRole('status')).toHaveTextContent(WARN);
      expect(input).toHaveAccessibleDescription(`${help} ${WARN}`);
    });

    it.each(KINDS)('$option: 100.000 no avisa y 100.001 sí', async ({ option, label }) => {
      setup();
      await choose(option);
      const input = screen.getByLabelText(label);
      await userEvent.type(input, '100000');
      expect(input).toHaveValue('100.000');
      expect(screen.queryByText(WARN)).toBeNull();
      await userEvent.clear(input);
      await userEvent.type(input, '100001');
      expect(screen.getByText(WARN)).toBeInTheDocument();
      await userEvent.clear(input);
      expect(screen.queryByText(WARN)).toBeNull();
    });

    it('vacío, en cero o sin números no es un valor alto', () => {
      for (const text of ['', ' ', '0', '000', 'abc', '100.000']) expect(feeLooksTooHigh(text)).toBe(false);
      expect(feeLooksTooHigh('100.001')).toBe(true);
    });

    it('al cambiar de tipo cambia el texto y se conserva el valor; con «No cobra» no queda ni campo ni aviso', async () => {
      setup({}, { card: card({ feeAmount: '1000000' }), onSubmit: vi.fn() });
      await choose(ON_USE.option);
      expect(screen.queryByLabelText(MONTHLY.label)).toBeNull();
      expect(screen.getByLabelText(ON_USE.label)).toHaveValue('1.000.000');
      await choose('No cobra');
      expect(screen.queryByLabelText(ON_USE.label)).toBeNull();
      expect(screen.queryByText(WARN)).toBeNull();
    });

    it('el aviso no bloquea crear la tarjeta', async () => {
      const a = setup();
      await userEvent.type(screen.getByLabelText('Nombre'), 'Visa');
      await userEvent.type(screen.getByLabelText('Día en que pagas'), '15');
      await userEvent.type(screen.getByLabelText('Día de corte'), '5');
      await userEvent.click(screen.getByRole('radio', { name: 'Bancolombia' }));
      await choose(MONTHLY.option);
      await userEvent.type(screen.getByLabelText(MONTHLY.label), '1000000');
      expect(screen.getByText(WARN)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Guardar tarjeta' }));
      expect(a.createCard).toHaveBeenCalledWith(expect.objectContaining({ feeKind: 'FIXED_MONTHLY', feeAmount: '1000000' }));
    });

    it('el aviso no bloquea guardar los cambios', async () => {
      const onSubmit = vi.fn().mockResolvedValue({ ok: true });
      setup({}, { card: card({ feeKind: 'ON_MOVEMENT', feeAmount: '1000000' }), onSubmit });
      await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ feeKind: 'ON_MOVEMENT', feeAmount: '1000000' }));
    });
  });

  it('muestra los errores y no envía', async () => {
    const a = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar tarjeta' }));
    expect(await screen.findByText('Escribe el nombre de la tarjeta.')).toBeInTheDocument();
    expect(screen.getByText('El día de pago va de 1 a 31.')).toBeInTheDocument();
    expect(a.createCard).not.toHaveBeenCalled();
  });

  it('al editar viene precargada', () => {
    setup({}, { card: card({ rateBasis: 'EA', rateText: '26,82' }), onSubmit: vi.fn() });
    expect(screen.getByLabelText('Nombre')).toHaveValue('Visa Bancolombia');
    expect(screen.getByLabelText('Valor mensual de la cuota de manejo')).toHaveValue('18.000');
    expect(screen.getByLabelText('Tasa')).toHaveValue('26,82');
    expect(screen.getByRole('radio', { name: 'Anual (E.A.)' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('PurchaseForm', () => {
  const setup = (over: Partial<CardsApi> = {}, props: Partial<Parameters<typeof PurchaseForm>[0]> = {}) => {
    const a = api(over);
    const onDone = vi.fn();
    render(<PurchaseForm cards={[card()]} today={TODAY} api={a} initialCardId="c1" onDone={onDone} onCancel={vi.fn()} {...props} />);
    return { a, onDone };
  };
  async function fill() {
    await userEvent.type(screen.getByLabelText('Qué compraste'), 'Nevera');
    await userEvent.type(screen.getByLabelText('Monto'), '1200000');
    await userEvent.click(screen.getByRole('radio', { name: '12' }));
  }

  it('los campos vienen en orden y la primera cuota se sugiere', () => {
    setup();
    const labels = Array.from(document.querySelectorAll('form label, form [role=radiogroup]')).map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(labels).toEqual(['Tarjeta', 'Qué compraste', 'Monto', 'Número de cuotas', 'Fecha de la compra', 'Primera cuota', 'Categoría (opcional)', 'Cuotas ya pagadas (opcional)', 'Esta compra me la dieron sin intereses', 'Es un avance']);
    expect(screen.getByLabelText('Primera cuota')).toHaveValue('2026-12-15');
  });

  it('el interruptor solo si la tarjeta cobra intereses, activado por defecto a 1 cuota', async () => {
    setup();
    const toggle = screen.getByRole('switch', { name: 'Esta compra me la dieron sin intereses' });
    expect(toggle).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: '12' }));
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('radio', { name: '6' }));
    expect(toggle).toBeChecked();
  });

  it('sin intereses en la tarjeta no aparece ese interruptor', () => {
    setup({}, { cards: [card({ chargesInterest: false, monthlyRatePpm: 0 })] });
    expect(screen.queryByRole('switch', { name: /sin intereses/ })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Es un avance' })).toBeInTheDocument();
  });

  it('Otro pide el número', async () => {
    setup();
    expect(screen.queryByLabelText('¿Cuántas cuotas?')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Otro' }));
    expect(screen.getByLabelText('¿Cuántas cuotas?')).toBeInTheDocument();
  });

  it('confirma con cifras exactas, 3 cuotas, Ver las 12 y las notas; guarda una sola vez', async () => {
    const { a, onDone } = setup();
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(a.addPurchase).not.toHaveBeenCalled();
    expect(screen.getByText('Vas a pagar 12 cuotas de $100.000: la primera el 15 dic y la última el 15 nov 2027. Intereses estimados: $156.000, se cobran aparte cada mes. Total a pagar: $1.356.000.')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Cuota 1 · 15 dic$100.000', 'Cuota 2 · 15 ene 2027$100.000', 'Cuota 3 · 15 feb 2027$100.000']);
    await userEvent.click(screen.getByRole('button', { name: 'Ver las 12' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(12);
    expect(screen.queryByText(/La cuota baja cada mes/)).toBeNull();
    expect(screen.getByText('Es un estimado: tu banco puede calcular un poco distinto.')).toBeInTheDocument();
    await userEvent.dblClick(screen.getByRole('button', { name: 'Sí, guardar la compra' }));
    expect(a.addPurchase).toHaveBeenCalledOnce();
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('sin intereses no muestra las notas de intereses', async () => {
    setup({ previewPurchase: vi.fn(() => ({ ok: true as const, preview: { ...preview12, totalInterest: '0', totalToPay: '1200000' } })) });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.queryByText(/Intereses/)).toBeNull();
    expect(screen.queryByText(/Es un estimado/)).toBeNull();
  });

  it('Corregir vuelve al formulario con lo escrito; el error de la vista previa se muestra', async () => {
    const { a } = setup();
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
    expect(screen.getByLabelText('Qué compraste')).toHaveValue('Nevera');
    expect(a.addPurchase).not.toHaveBeenCalled();
    vi.mocked(a.previewPurchase).mockReturnValueOnce({ ok: false, error: 'El monto es demasiado grande.' });
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('El monto es demasiado grande.');
  });

  it('con pagos solo deja editar descripción y categoría', async () => {
    const { a } = setup({}, { purchase: purchase() });
    expect(screen.queryByLabelText('Monto')).toBeNull();
    expect(screen.queryByLabelText('Primera cuota')).toBeNull();
    expect(screen.getByText('Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría. El monto, las cuotas y las fechas quedan como están.')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Qué compraste'));
    await userEvent.type(screen.getByLabelText('Qué compraste'), 'Nevera nueva');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(a.updatePurchase).toHaveBeenCalledWith('p1', {
      cardId: 'c1', description: 'Nevera nueva', amount: '1200000', installments: 12, purchaseDate: '2026-08-02', firstDueDate: '2026-09-15', category: 'Hogar', paidInstallments: 3, withoutInterest: false, commission: '0',
    });
    expect(a.previewPurchase).not.toHaveBeenCalled();
  });

  it('editar sin cuotas pagadas guarda sin pasar por la confirmación', async () => {
    const { a } = setup({}, { purchase: purchase({ paidInstallments: 0, locked: false }) });
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(a.updatePurchase).toHaveBeenCalledOnce();
  });

  describe('Es un avance', () => {
    const box = () => screen.getByRole('switch', { name: 'Es un avance' });
    const commission = () => screen.getByLabelText('Comisión del avance');
    const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
    const unpaid = (over: Partial<PurchaseView> = {}) => purchase({ paidInstallments: 0, paidCount: 0, locked: false, ...over });
    async function change(field: HTMLElement, text: string) {
      await userEvent.clear(field);
      if (text) await userEvent.type(field, text);
    }

    it('al marcarlo aparece la comisión con 5.000, se puede cambiar, y se envía', async () => {
      const { a } = setup();
      await fill();
      expect(box()).not.toBeChecked();
      expect(screen.queryByLabelText('Comisión del avance')).toBeNull();
      await userEvent.click(screen.getByText('Es un avance'));
      expect(commission()).toHaveValue('5.000');
      await press('Continuar');
      await press('Corregir');
      await change(commission(), '7500');
      expect(commission()).toHaveValue('7.500');
      await press('Continuar');
      await press('Sí, guardar la compra');
      expect(vi.mocked(a.previewPurchase).mock.calls.map(([, input]) => input.commission)).toContain('5000');
      expect(a.addPurchase).toHaveBeenCalledWith(expect.objectContaining({ commission: '7500' }));
    });

    it('sin la casilla, la compra no lleva comisión', async () => {
      const { a } = setup();
      await fill();
      await press('Continuar');
      await press('Sí, guardar la compra');
      expect(vi.mocked(a.addPurchase).mock.calls[0]![0].commission).toBeUndefined();
    });

    it('se marca con el teclado, y desmarcarla y volverla a marcar conserva lo escrito', async () => {
      setup();
      box().focus();
      await userEvent.keyboard(' ');
      expect(box()).toBeChecked();
      await userEvent.tab();
      expect(commission()).toHaveFocus();
      await change(commission(), '7500');
      await userEvent.click(box());
      expect(screen.queryByLabelText('Comisión del avance')).toBeNull();
      await userEvent.click(box());
      expect(commission()).toHaveValue('7.500');
    });

    it('vacía: el error va con su campo y no se avanza', async () => {
      const { a } = setup();
      await fill();
      await userEvent.click(box());
      await change(commission(), '');
      await press('Continuar');
      expect(commission()).toBeInvalid();
      expect(commission()).toHaveAccessibleDescription('Escribe la comisión del avance.');
      expect(a.previewPurchase).not.toHaveBeenCalled();
    });

    it('al editar empieza como está guardada', () => {
      setup({}, { purchase: unpaid({ commission: '7500', commissionOwed: '7500' }) });
      expect(box()).toBeChecked();
      expect(commission()).toHaveValue('7.500');
      cleanup();
      setup({}, { purchase: unpaid() });
      expect(box()).not.toBeChecked();
    });

    it.each([['5000'], ['0']])('editar solo el texto guarda directo con su comisión de %s', async (saved) => {
      const { a } = setup({}, { purchase: unpaid({ commission: saved, commissionOwed: saved }) });
      await userEvent.type(screen.getByLabelText('Qué compraste'), ' nueva');
      await press('Guardar cambios');
      expect(a.updatePurchase).toHaveBeenCalledWith('p1', expect.objectContaining({ description: 'Nevera nueva', commission: saved }));
      expect(a.previewPurchase).not.toHaveBeenCalled();
    });

    it.each<[string, () => Promise<void>, string]>([
      ['cambiarla', () => change(commission(), '7500'), '7500'],
      ['desmarcarla', () => userEvent.click(box()), '0'],
      ['dejarla en 0', () => change(commission(), '0'), '0'],
    ])('al editar, %s pide confirmar y la envía', async (_, edit, sent) => {
      const { a } = setup({}, { purchase: unpaid({ commission: '5000', commissionOwed: '5000' }) });
      await edit();
      await press('Guardar cambios');
      await screen.findByRole('region', { name: 'Confirmar compra' });
      expect(a.updatePurchase).not.toHaveBeenCalled();
      expect(a.previewPurchase).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ commission: sent }), expect.anything());
      await press('Sí, guardar la compra');
      expect(a.updatePurchase).toHaveBeenCalledWith('p1', expect.objectContaining({ commission: sent }));
    });

    it('bajar el monto por debajo de la comisión guardada muestra el error en la comisión y no la cambia', async () => {
      const { a } = setup({}, { purchase: unpaid({ commission: '5000', commissionOwed: '5000' }) });
      await change(screen.getByLabelText('Monto'), '4000');
      await press('Guardar cambios');
      expect(commission()).toHaveAccessibleDescription('La comisión no puede ser mayor que el monto.');
      expect(commission()).toHaveValue('5.000');
      expect(a.updatePurchase).not.toHaveBeenCalled();
    });

    it('con pagos no ofrece cambiarla, dice cuánto es y la envía igual', async () => {
      const { a } = setup({}, { purchase: unpaid({ commission: '5000', locked: true }) });
      expect(screen.queryByRole('switch')).toBeNull();
      expect(screen.queryByLabelText('Comisión del avance')).toBeNull();
      expect(screen.getByText('Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría. El monto, las cuotas, las fechas y la comisión de $5.000 quedan como están.')).toBeInTheDocument();
      await press('Guardar cambios');
      expect(a.updatePurchase).toHaveBeenCalledWith('p1', expect.objectContaining({ commission: '5000', amount: '1200000' }));
    });
  });

  describe('errores de los campos', () => {
    const send = () => userEvent.click(screen.getByRole('button', { name: /^(Continuar|Guardar cambios)$/ }));
    async function change(label: string, text: string) {
      await userEvent.clear(screen.getByLabelText(label));
      if (text) await userEvent.type(screen.getByLabelText(label), text);
    }

    it('cada error va unido a su campo y el foco pasa al primero que falta, en el orden de la pantalla', async () => {
      setup({}, { cards: [card(), card({ id: 'c2', name: 'Otra' })], initialCardId: undefined });
      const cards = screen.getByRole('radiogroup', { name: 'Tarjeta' });
      const step = async (field: HTMLElement, message: string, focused = field) => {
        await send();
        expect(field).toBeInvalid();
        expect(field).toHaveAccessibleDescription(message);
        expect(focused).toHaveFocus();
      };
      await userEvent.click(screen.getByRole('radio', { name: 'Otro' }));
      await userEvent.click(screen.getByRole('switch', { name: 'Es un avance' }));
      await change('Fecha de la compra', '');
      await change('Cuotas ya pagadas (opcional)', '99');
      await change('Comisión del avance', '');
      await step(cards, 'Elige la tarjeta.', within(cards).getByRole('radio', { name: 'Visa Bancolombia' }));
      await userEvent.click(screen.getByRole('radio', { name: 'Visa Bancolombia' }));
      await step(screen.getByLabelText('Qué compraste'), 'Escribe qué compraste.');
      expect(cards).not.toBeInvalid();
      expect(cards).not.toHaveAccessibleDescription();
      await change('Qué compraste', 'Nevera');
      await step(screen.getByLabelText('Monto'), 'Escribe un monto mayor a cero.');
      await change('Monto', '100000');
      await step(screen.getByLabelText('¿Cuántas cuotas?'), 'El número de cuotas va de 1 a 72.');
      await change('¿Cuántas cuotas?', '8');
      await step(screen.getByLabelText('Fecha de la compra'), 'Elige la fecha de la compra.');
      await change('Fecha de la compra', '2026-11-08');
      await change('Primera cuota', '2026-11-01');
      await step(screen.getByLabelText('Primera cuota'), 'La primera cuota no puede ser antes de la compra.');
      await change('Primera cuota', '2026-12-15');
      await step(screen.getByLabelText('Cuotas ya pagadas (opcional)'), 'Las cuotas ya pagadas no pueden ser más que el total de cuotas.');
      await change('Cuotas ya pagadas (opcional)', '');
      await step(screen.getByLabelText('Comisión del avance'), 'Escribe la comisión del avance.');
      await change('Comisión del avance', '5000');
      await send();
      expect(screen.getByRole('region', { name: 'Confirmar compra' })).toBeInTheDocument();
    });

    it('al volver a enviar sin corregir, el foco vuelve al campo', async () => {
      setup();
      await send();
      screen.getByLabelText('Primera cuota').focus();
      await send();
      expect(screen.getByLabelText('Qué compraste')).toHaveFocus();
    });

    it('escribir en otro campo no devuelve el foco al del error', async () => {
      setup();
      await send();
      await userEvent.type(screen.getByLabelText('Categoría (opcional)'), 'Hogar');
      expect(screen.getByLabelText('Categoría (opcional)')).toHaveValue('Hogar');
      expect(screen.getByLabelText('Categoría (opcional)')).toHaveFocus();
    });

    it('en una compra con pagos, la descripción vacía también', async () => {
      const { a } = setup({}, { purchase: purchase() });
      await change('Qué compraste', '');
      await send();
      expect(screen.getByLabelText('Qué compraste')).toHaveFocus();
      expect(screen.getByLabelText('Qué compraste')).toHaveAccessibleDescription('Escribe qué compraste.');
      expect(a.updatePurchase).not.toHaveBeenCalled();
    });
  });

  describe('lo que se confirma es lo que se guarda', () => {
    it('si la tarjeta cambia con la confirmación abierta, las cifras se calculan otra vez', async () => {
      const a = api({
        previewPurchase: vi.fn((c: { monthlyRatePpm: number }) => ({ ok: true as const, preview: c.monthlyRatePpm === 20000 ? preview12 : { ...preview12, totalInterest: '78000', totalToPay: '1278000' } })),
      });
      const form = (c: CardView) => <PurchaseForm cards={[c]} today={TODAY} api={a} initialCardId="c1" onDone={vi.fn()} onCancel={vi.fn()} />;
      const { rerender } = render(form(card()));
      await fill();
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      expect(screen.getByText(/Total a pagar: \$1\.356\.000\.$/)).toBeInTheDocument();
      rerender(form(card({ monthlyRatePpm: 10000 })));
      expect(screen.getByText(/Total a pagar: \$1\.278\.000\.$/)).toBeInTheDocument();
    });

    it.each<[string, (a: CardsApi) => CardView[], string]>([
      ['el cálculo nuevo falla', (a) => {
        vi.mocked(a.previewPurchase).mockReturnValue({ ok: false, error: 'El monto es demasiado grande.' });
        return [card({ monthlyRatePpm: 90000 })];
      }, 'El monto es demasiado grande.'],
      ['la tarjeta ya no está', () => [card({ id: 'c2', name: 'Otra' })], 'No encontramos esta tarjeta. Cierra el formulario y revisa tus tarjetas.'],
    ])('con la confirmación abierta, si %s, vuelve al formulario y dice por qué', async (_, change, message) => {
      const a = api({ addPurchase: vi.fn().mockResolvedValue({ ok: false, error: 'Un error anterior.' }) });
      const form = (cards: CardView[]) => <PurchaseForm cards={cards} today={TODAY} api={a} initialCardId="c1" onDone={vi.fn()} onCancel={vi.fn()} />;
      const { rerender } = render(form([card()]));
      await fill();
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      await userEvent.click(screen.getByRole('button', { name: 'Sí, guardar la compra' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Un error anterior.');
      rerender(form(change(a)));
      expect(screen.queryByRole('region', { name: 'Confirmar compra' })).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(screen.getByLabelText('Qué compraste')).toHaveValue('Nevera');
      expect(screen.getByLabelText('Monto')).toHaveFocus();
    });

    it('si la tarjeta ya no está, «Continuar» lo sigue diciendo con el mismo mensaje', async () => {
      const a = api();
      const form = (cards: CardView[]) => <PurchaseForm cards={cards} today={TODAY} api={a} initialCardId="c1" onDone={vi.fn()} onCancel={vi.fn()} />;
      const { rerender } = render(form([card()]));
      await fill();
      rerender(form([card({ id: 'c2', name: 'Otra' })]));
      for (let i = 0; i < 2; i++) {
        await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
        expect(screen.getByRole('alert')).toHaveTextContent('No encontramos esta tarjeta. Cierra el formulario y revisa tus tarjetas.');
        expect(screen.queryByText('Elige la fecha de la primera cuota.')).toBeNull();
      }
      expect(a.previewPurchase).not.toHaveBeenCalled();
    });

    it('si falla la revisión del manejo lo dice, no pasa a confirmar sin el aviso, y deja volver a intentar', async () => {
      const impact = vi.fn().mockRejectedValueOnce(new Error('base cerrada')).mockResolvedValue({ lostCount: 1, lostAmount: '18000', changedCount: 0 });
      const { a } = setup({ purchaseChangeImpact: impact }, { purchase: purchase({ paidInstallments: 0, locked: false }) });
      await userEvent.type(screen.getByLabelText('Monto'), '0');
      await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos guardar. Intenta de nuevo.');
      expect(screen.queryByRole('region', { name: 'Confirmar compra' })).toBeNull();
      expect(a.updatePurchase).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(await screen.findByText('Dejarás de ver 1 cuota de manejo por $18.000.')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('una revisión descartada que falla no muestra error ni suelta el botón de la nueva', async () => {
      const ends: { fail: () => void; ok: () => void }[] = [];
      const impact = vi.fn(() => new Promise<FeeImpact>((ok, fail) => ends.push({ ok: () => ok({ lostCount: 0, lostAmount: '0', changedCount: 0 }), fail: () => fail(new Error('base cerrada')) })));
      setup({ purchaseChangeImpact: impact }, { purchase: purchase({ paidInstallments: 0, locked: false }) });
      const save = () => screen.getByRole('button', { name: 'Guardar cambios' });
      await userEvent.type(screen.getByLabelText('Monto'), '0');
      await userEvent.click(save());
      await userEvent.type(screen.getByLabelText('Monto'), '0');
      await userEvent.click(save());
      await act(async () => ends[0]!.fail());
      expect(screen.queryByRole('alert')).toBeNull();
      expect(save()).toBeDisabled();
      await act(async () => ends[1]!.ok());
      expect(screen.getByRole('region', { name: 'Confirmar compra' })).toBeInTheDocument();
    });

    it('el foco va al resumen al abrirse, y al monto al corregir; al abrir el formulario no se mueve', async () => {
      setup();
      expect(document.body).toHaveFocus();
      await fill();
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      expect(screen.getByText(/^Vas a pagar 12 cuotas/)).toHaveFocus();
      await userEvent.click(screen.getByRole('button', { name: 'Ver las 12' }));
      expect(screen.getByRole('button', { name: 'Ver menos' })).toHaveFocus();
      await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
      expect(screen.getByLabelText('Monto')).toHaveFocus();
    });

    it('un error al guardar no se queda en el formulario al volver a intentar', async () => {
      setup({ addPurchase: vi.fn().mockResolvedValue({ ok: false, error: 'Un error anterior.' }) });
      await fill();
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      await userEvent.click(screen.getByRole('button', { name: 'Sí, guardar la compra' }));
      await screen.findByRole('alert');
      await userEvent.click(screen.getByRole('button', { name: 'Corregir' }));
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
      expect(screen.getByRole('region', { name: 'Confirmar compra' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('si se cambia un dato mientras se revisa el manejo, esa confirmación se descarta', async () => {
      let finish: (v: FeeImpact) => void = () => undefined;
      const { a } = setup({ purchaseChangeImpact: vi.fn(() => new Promise<FeeImpact>((r) => (finish = r))) }, { purchase: purchase({ paidInstallments: 0, locked: false }) });
      await userEvent.type(screen.getByLabelText('Monto'), '0');
      await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      await userEvent.click(screen.getByRole('switch', { name: 'Es un avance' }));
      await act(async () => finish({ lostCount: 0, lostAmount: '0', changedCount: 0 }));
      expect(screen.queryByRole('region', { name: 'Confirmar compra' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeEnabled();
      expect(a.updatePurchase).not.toHaveBeenCalled();
    });
  });
});

describe('CardsScreen', () => {
  const setup = (cards: CardView[] = [card()], over: Partial<CardsApi> = {}, list: Account[] = accounts) => {
    const a = api(over);
    render(<CardsScreen cards={cards} accounts={list} today={TODAY} api={a} />);
    return a;
  };

  it('estado vacío', () => {
    setup([]);
    expect(screen.getByText('Aquí verás lo que debes en tus tarjetas de crédito. Empieza agregando una.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar tarjeta' })).toBeEnabled();
  });

  it('sin cuentas no deja agregar y explica por qué', () => {
    setup([], {}, []);
    expect(screen.getByRole('button', { name: 'Agregar tarjeta' })).toBeDisabled();
    expect(screen.getByText('Primero crea una cuenta desde la que pagarás la tarjeta.')).toBeInTheDocument();
  });

  it('avisa si hay una cuenta tipo tarjeta de crédito', () => {
    setup([card()], {}, [...accounts, { id: 'cr', name: 'Crédito', type: 'CREDIT', initialBalance: cop('0') }]);
    expect(screen.getByText('Tienes una cuenta tipo tarjeta de crédito. Si registras aquí esa misma tarjeta, no sumes su deuda dos veces.')).toBeInTheDocument();
  });

  it('una tarjeta muestra deuda, compras con su próxima cuota y manejo', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Visa Bancolombia' })).toBeInTheDocument();
    expect(screen.getByText('Debes en total $900.000')).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'cuota 4 de 12 · $100.000 el 15 dic')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar compra en Visa Bancolombia' })).toBeInTheDocument();
    expect(screen.getByText('Pagadas 3 · faltan 9')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deshacer último pago: Nevera' })).toBeInTheDocument();
    expect(screen.getByText('Manejo Visa Bancolombia (noviembre 2026)')).toBeInTheDocument();
  });

  it('una compra sin pagos no ofrece deshacer; una cerrada no ofrece pagar', () => {
    setup([card({ purchases: [purchase({ paidInstallments: 0 }), purchase({ id: 'p2', description: 'Sofá', closedOn: '2026-10-01', next: null })] })]);
    expect(screen.queryByRole('button', { name: 'Deshacer último pago: Nevera' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pagar cuota: Sofá' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deshacer último pago: Sofá' })).toBeNull();
    expect(screen.getByText('Liquidada el 1 oct')).toBeInTheDocument();
  });

  describe('la fila de cada compra', () => {
    const advance = (over: Partial<PurchaseView> = {}) =>
      purchase({
        description: 'Avance a cuenta',
        amount: '1000000',
        installments: 8,
        installmentCount: 8,
        paidInstallments: 0,
        paidCount: 0,
        firstDueDate: '2026-12-18',
        commission: '5000',
        commissionOwed: '5000',
        next: { number: 1, dueDate: '2026-12-18', capital: '125000' },
        ...over,
      });
    /** Los textos de la fila, sin los botones. */
    const row = (p: PurchaseView, today: string) => {
      render(<CardsScreen cards={[card({ purchases: [p], pendingFees: [] })]} accounts={accounts} today={today} api={api()} />);
      const item = screen.getByText(p.description).closest('li')!;
      return [...item.querySelectorAll('p')].map((el) => el.textContent);
    };

    it('dice qué cuota sigue, solo su capital, y la comisión en su propia línea', () => {
      expect(row(advance(), '2026-12-01')).toEqual(['cuota 1 de 8 · $125.000 el 18 dic', 'Comisión $5.000 el 18 dic']);
    });

    it('vencida: dice qué cuota es y desde cuándo', () => {
      expect(row(advance({ commissionOwed: '0' }), '2026-12-20')).toEqual(['cuota 1 de 8 · Vencida el 18 dic: $125.000']);
      expect(screen.getByText('Vencida el 18 dic: $125.000')).toBeInTheDocument();
    });

    it.each([
      ['el día antes', '2026-12-17', 'Comisión $5.000 el 18 dic'],
      ['el mismo día', '2026-12-18', 'Comisión $5.000 el 18 dic'],
      ['el día después', '2026-12-19', 'Comisión vencida el 18 dic: $5.000'],
    ])('la comisión %s de su fecha, con cuota por pagar y sin ella', (_, today, line) => {
      expect(row(advance(), today)[1]).toBe(line);
      cleanup();
      expect(row(advance({ paidCount: 8, next: null }), today)).toEqual(['Solo falta por pagar:', line]);
    });

    it('la comisión vencida se destaca igual que la cuota vencida', () => {
      row(advance(), '2026-12-20');
      const installmentText = screen.getByText('Vencida el 18 dic: $125.000');
      const commissionText = screen.getByText('Comisión vencida el 18 dic: $5.000');
      expect(commissionText.tagName).toBe('STRONG');
      expect(commissionText.className).toBe(installmentText.className);
    });

    it('la que vence hoy no está vencida', () => {
      expect(row(advance({ commissionOwed: '0' }), '2026-12-18')).toEqual(['cuota 1 de 8 · $125.000 el 18 dic']);
    });

    it('con cuotas adelantadas, el número de cuota y las pagadas cuentan lo mismo', () => {
      const p = advance({ paidCount: 3, commissionOwed: '0', next: { number: 4, dueDate: '2027-03-18', capital: '125000' } });
      expect(row(p, '2026-12-01')).toEqual(['cuota 4 de 8 · $125.000 el 18 mar 2027']);
      expect(screen.getByText('Pagadas 3 · faltan 5')).toBeInTheDocument();
    });

    it('pagada por completo solo si no falta nada', () => {
      expect(row(advance({ paidCount: 8, next: null, commissionOwed: '0' }), '2026-12-01')).toEqual(['Pagada por completo']);
    });

    it.each([
      ['la comisión', { commissionOwed: '5000' }, ['Solo falta por pagar:', 'Comisión $5.000 el 18 dic']],
      ['intereses', { commissionOwed: '0', interestOwed: '1200' }, ['Solo falta por pagar:', 'Intereses $1.200']],
      ['las dos cosas', { commissionOwed: '5000', interestOwed: '1200' }, ['Solo falta por pagar:', 'Comisión $5.000 el 18 dic', 'Intereses $1.200']],
    ])('con todo el capital pagado pero faltando %s, dice qué falta', (_, over, lines) => {
      expect(row(advance({ paidCount: 8, next: null, ...over }), '2026-12-01')).toEqual(lines);
      expect(screen.queryByText('Pagada por completo')).toBeNull();
    });

    it('los intereses vencidos van en su propia línea, con próxima cuota o sin ella', () => {
      const owed = { commissionOwed: '0', interestOwed: '30000', interestOverdue: '20000' };
      // Con próxima cuota, lo que aún no vence (10.000) se ve solo en el extracto.
      expect(row(advance({ ...owed, paidCount: 1, next: { number: 2, dueDate: '2027-01-18', capital: '125000' } }), '2026-12-20')).toEqual(['cuota 2 de 8 · $125.000 el 18 ene 2027', 'Intereses vencidos: $20.000']);
      cleanup();
      // Sin capital por pagar, las dos líneas suman lo que falta: 20.000 + 10.000.
      expect(row(advance({ ...owed, paidCount: 8, next: null }), '2026-12-20')).toEqual(['Solo falta por pagar:', 'Intereses vencidos: $20.000', 'Intereses $10.000']);
      cleanup();
      expect(row(advance({ ...owed, interestOwed: '20000', paidCount: 8, next: null }), '2026-12-20')).toEqual(['Solo falta por pagar:', 'Intereses vencidos: $20.000']);
    });

    it('los intereses vencidos se destacan igual que la comisión vencida', () => {
      row(advance({ interestOwed: '20000', interestOverdue: '20000' }), '2026-12-20');
      const interestText = screen.getByText('Intereses vencidos: $20.000');
      expect(interestText.tagName).toBe('STRONG');
      expect(interestText.className).toBe(screen.getByText('Comisión vencida el 18 dic: $5.000').className);
    });

    it.each([
      ['por vencer', '2026-12-01', '$125.000 el 18 dic'],
      ['vencida', '2026-12-20', 'Vencida el 18 dic: $125.000'],
    ])('el separador de una cuota %s va pegado a lo que sigue, no al final de la primera parte', (_, today, rest) => {
      row(advance({ commissionOwed: '0' }), today);
      const separator = screen.getByText('·');
      expect(separator.parentElement?.textContent).toBe(` · ${rest}`);
    });

    it('mientras queda capital, los intereses no se repiten en la fila: van en el extracto', () => {
      expect(row(advance({ commissionOwed: '0', interestOwed: '20000' }), '2026-12-01')).toEqual(['cuota 1 de 8 · $125.000 el 18 dic']);
    });
  });

  it('la cabecera no repite el extracto: sin él, dice que no hay cuotas por pagar', () => {
    setup([card(), card({ id: 'c2', name: 'Sin deuda', debt: '0', purchases: [], pendingFees: [], payable: false, statement: null })]);
    const head = (name: string) => [...screen.getByRole('heading', { name }).parentElement!.querySelectorAll('p')].map((el) => el.textContent);
    expect(head('Visa Bancolombia')).toEqual(['Debes en total $900.000']);
    expect(head('Sin deuda')).toEqual(['Debes en total $0', 'Sin cuotas por pagar']);
  });

  it('deshacer pide confirmación', async () => {
    const a = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Deshacer último pago: Nevera' }));
    expect(a.undoLastPayment).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sí, deshacer' }));
    expect(a.undoLastPayment).toHaveBeenCalledWith('p1', { installment: 3 });
  });

  it('borrar la tarjeta avisa qué pasa con los pagos', async () => {
    const a = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Eliminar tarjeta Visa Bancolombia' }));
    expect(screen.getByText('Se borran la tarjeta y sus compras. Los pagos que ya hiciste se quedan en tu historial.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sí, eliminar' }));
    expect(a.removeCard).toHaveBeenCalledWith('c1');
  });

  it('borrar una compra avisa qué pasa con los pagos', async () => {
    const a = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Eliminar compra Nevera' }));
    expect(screen.getByText('Se quita la deuda de esta compra. Los pagos que ya hiciste se quedan en tu historial.')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Sí, eliminar' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Sí, eliminar' }));
    expect(a.removePurchase).toHaveBeenCalledWith('p1');
  });

  it('Agregar compra abre el formulario con esa tarjeta elegida y vuelve a la lista al cancelar', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Agregar compra en Visa Bancolombia' }));
    expect(await screen.findByRole('radio', { name: 'Visa Bancolombia' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('Debes en total $900.000')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByText('Debes en total $900.000')).toBeInTheDocument();
  });
});
