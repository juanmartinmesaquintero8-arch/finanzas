import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '@/application/create-services';
import { formatMoney } from '@finanzas/ui';
import { makeServices, renderWithServices } from '@/test-utils';
import { HomeScreen } from './HomeScreen';
import { ScheduledPage } from './ScheduledPage';

let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(search),
}));

let services: AppServices;
let accountId = '';
beforeEach(async () => {
  search = 'tipo=tarjetas';
  services = await makeServices();
  await services.accounts.create({ name: 'Bancolombia', type: 'BANK', initialBalance: '5000000' });
  accountId = (await services.accounts.list())[0]!.id;
});

async function createCard(over = {}) {
  await services.cards.createCard({ name: 'Visa', dueDay: 15, paymentAccountId: accountId, feeKind: 'NONE', rateBasis: 'MV', rateText: '2', ...over });
  return (await services.cards.list())[0]!;
}

describe('Programados: Tarjetas', () => {
  it('el selector lleva a Tarjetas con ?tipo=tarjetas y muestra su estado vacío', async () => {
    await renderWithServices(<ScheduledPage />, services);
    const group = await screen.findByRole('group', { name: 'Tipo de programado' });
    expect(within(group).getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('href', '/programados?tipo=tarjetas');
    expect(within(group).getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('aria-current', 'true');
    expect(await screen.findByText('Aquí verás lo que debes en tus tarjetas de crédito. Empieza agregando una.')).toBeInTheDocument();
  });

  it('flujo completo: crea la tarjeta, agrega la compra con vista previa exacta y abona con «Pagar tarjeta»', async () => {
    await renderWithServices(<ScheduledPage />, services);
    await userEvent.click(await screen.findByRole('button', { name: 'Agregar tarjeta' }));
    await userEvent.type(await screen.findByLabelText('Nombre'), 'Visa Bancolombia');
    await userEvent.type(screen.getByLabelText('Día en que pagas'), '15');
    await userEvent.type(screen.getByLabelText('Día de corte'), '5');
    await userEvent.click(screen.getByRole('radio', { name: 'Bancolombia' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Con intereses' }));
    await userEvent.type(screen.getByLabelText('Tasa'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar tarjeta' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Agregar compra en Visa Bancolombia' }));
    await userEvent.type(await screen.findByLabelText('Qué compraste'), 'Nevera');
    await userEvent.type(screen.getByLabelText('Monto'), '1200000');
    await userEvent.click(screen.getByRole('radio', { name: '12' }));
    expect(screen.getByLabelText('Primera cuota')).toHaveValue('2026-04-15');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.getByText('Vas a pagar 12 cuotas de $100.000: la primera el 15 abr y la última el 15 mar 2027. Intereses estimados: $156.000, se cobran aparte cada mes. Total a pagar: $1.356.000.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sí, guardar la compra' }));

    expect(await screen.findByText('Debes en total $1.200.000')).toBeInTheDocument();
    // Aún no vence nada (la 1 es del 15 de abril): todo lo que se paga es adelanto, sin preguntar nada.
    await userEvent.click(screen.getByRole('button', { name: 'Pagar tarjeta Visa Bancolombia' }));
    await userEvent.type(await screen.findByLabelText('¿Cuánto pagaste?'), '100000');
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('heading', { name: 'Así se reparte tu pago de $100.000' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sí, registrar el pago' }));
    expect(await screen.findByText('Pago registrado.')).toBeInTheDocument();
    expect(await screen.findByText('Debes en total $1.100.000')).toBeInTheDocument();
    // El plan no se recorta: la cuota 1 ya tiene su capital adelantado y sigue la 2. Sus intereses van en el extracto.
    expect(screen.getByText('Pagadas 1 · faltan 11')).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'cuota 2 de 12 · $100.000 el 15 may')).toBeInTheDocument();
    expect((await services.transactions.page({})).items).toHaveLength(1);
    expect((await services.summary.projection('2026-03-31')).netWorth.amount).toBe('4900000');
  });

  it('manejo con movimiento: una compra nueva hace aparecer la cuota del mes siguiente en la pantalla', async () => {
    const card = await createCard({ feeKind: 'ON_MOVEMENT', feeAmount: '18000' });
    await renderWithServices(<ScheduledPage />, services);
    await screen.findByText('Debes en total $0');
    expect(screen.queryByText('Manejo Visa (marzo 2026)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pagar tarjeta Visa' })).toBeNull();
    await services.cards.addPurchase({ cardId: card.id, description: 'Libro', amount: '50000', installments: 1, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', withoutInterest: true });
    expect(await screen.findByText('Manejo Visa (marzo 2026)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pagar tarjeta Visa' })).toBeInTheDocument();
  });

  it('con una cuenta tipo crédito avisa para no contar doble', async () => {
    await services.accounts.create({ name: 'Tarjeta vieja', type: 'CREDIT', initialBalance: '0' });
    await renderWithServices(<ScheduledPage />, services);
    expect(await screen.findByText('Tienes una cuenta tipo tarjeta de crédito. Si registras aquí esa misma tarjeta, no sumes su deuda dos veces.')).toBeInTheDocument();
  });

  it('las otras pestañas siguen funcionando', async () => {
    search = '';
    await renderWithServices(<ScheduledPage />, services);
    expect(await screen.findByRole('button', { name: '+ Nuevo gasto programado' })).toBeInTheDocument();
  });
});

describe('avances con comisión, de la pantalla a lo guardado', () => {
  const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
  /** Lo guardado. En `act`: mientras se lee, la pantalla puede estar recibiendo el mismo cambio. */
  const purchase = () => act(async () => (await services.cards.list())[0]!.purchases[0]!);
  async function change(label: string, text: string) {
    await userEvent.clear(screen.getByLabelText(label));
    await userEvent.type(screen.getByLabelText(label), text);
  }
  /** La pantalla de Tarjetas, ya con los servicios cargados. */
  const openCards = () => act(async () => void (await renderWithServices(<ScheduledPage />, services)));
  /** Una compra ya guardada y su formulario de edición abierto. */
  async function editing(over = {}) {
    const card = await createCard({ rateBasis: undefined, rateText: undefined });
    expect(await services.cards.addPurchase({ cardId: card.id, description: 'Avance', amount: '1000000', installments: 8, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', commission: '5000', ...over })).toEqual({ ok: true });
    await openCards();
    await openEdit();
    return purchase();
  }
  async function openEdit() {
    await userEvent.click(await screen.findByRole('button', { name: /^Editar compra/ }));
    await screen.findByLabelText('Qué compraste');
  }
  const listShown = () => screen.findByRole('button', { name: /^Editar compra/ });

  it('registra el avance con lo que dice la confirmación', async () => {
    await createCard({ rateBasis: undefined, rateText: undefined });
    await openCards();
    await userEvent.click(await screen.findByRole('button', { name: 'Agregar compra en Visa' }));
    await userEvent.type(await screen.findByLabelText('Qué compraste'), 'Avance');
    await userEvent.type(screen.getByLabelText('Monto'), '1000000');
    await userEvent.click(screen.getByRole('radio', { name: 'Otro' }));
    await userEvent.type(screen.getByLabelText('¿Cuántas cuotas?'), '8');
    await userEvent.click(screen.getByRole('switch', { name: 'Es un avance' }));
    await press('Continuar');
    expect(screen.getByText('Vas a pagar 8 cuotas de $125.000: la primera el 15 abr y la última el 15 nov. Comisión: $5.000 con la primera cuota. Total a pagar: $1.005.000.')).toBeInTheDocument();
    await press('Sí, guardar la compra');
    await listShown();
    expect(await purchase()).toMatchObject({ amount: '1000000', installments: 8, commission: '5000', commissionOwed: '5000' });
  });

  it.each([
    ['con comisión', {}],
    ['sin comisión', { commission: undefined }],
    ['con cuotas ya pagadas', { paidInstallments: 2 }],
  ])('una compra %s: abrirla y guardarla solo cambia el texto', async (_, over) => {
    const before = await editing(over);
    await change('Qué compraste', 'Otro nombre');
    await press('Guardar cambios');
    await listShown();
    expect(await purchase()).toEqual({ ...before, description: 'Otro nombre' });
  });

  it('desmarcar «Es un avance» quita la comisión y nada más', async () => {
    const before = await editing();
    await userEvent.click(screen.getByRole('switch', { name: 'Es un avance' }));
    await press('Guardar cambios');
    expect(await screen.findByText('Vas a pagar 8 cuotas de $125.000: la primera el 15 abr y la última el 15 nov. Total a pagar: $1.000.000.')).toBeInTheDocument();
    await press('Sí, guardar la compra');
    await listShown();
    expect(await purchase()).toEqual({ ...before, commission: '0', commissionOwed: '0' });
  });

  it('bajar el monto por debajo de la comisión no guarda; al corregirla, sí', async () => {
    const before = await editing();
    await change('Monto', '4000');
    await press('Guardar cambios');
    expect(screen.getByLabelText('Comisión del avance')).toHaveAccessibleDescription('La comisión no puede ser mayor que el monto.');
    expect(await purchase()).toEqual(before);
    await change('Comisión del avance', '4000');
    await press('Guardar cambios');
    await userEvent.click(await screen.findByRole('button', { name: 'Sí, guardar la compra' }));
    await listShown();
    expect(await purchase()).toMatchObject({ amount: '4000', commission: '4000' });
  });

  it('con un pago de tarjeta: explica qué no cambia, y el texto sí se guarda', async () => {
    const card = await createCard({ rateBasis: undefined, rateText: undefined });
    await services.cards.addPurchase({ cardId: card.id, description: 'Avance', amount: '1000000', installments: 8, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15', commission: '5000' });
    expect(await services.cards.payCard(card.id, { amount: '1000', paidOn: '2026-03-10', fromAccountId: accountId, paymentId: 'pg1' })).toEqual({ ok: true });
    const before = await purchase();
    await openCards();
    await openEdit();
    expect(screen.getByText(/la comisión de \$5\.000 quedan como están\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    await change('Qué compraste', 'Otro nombre');
    await press('Guardar cambios');
    await listShown();
    expect(await purchase()).toEqual({ ...before, description: 'Otro nombre' });
  });
});

describe('Inicio con tarjetas', () => {
  it('muestra la deuda total, informativa: no se resta del Saldo Real', async () => {
    search = '';
    const card = await createCard();
    await services.cards.addPurchase({ cardId: card.id, description: 'Nevera', amount: '1200000', installments: 12, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15' });
    await renderWithServices(<HomeScreen />, services);
    expect(await screen.findByText('Deuda total en tarjetas')).toBeInTheDocument();
    expect(screen.getByText('$1.200.000')).toBeInTheDocument();
    const projection = await services.summary.projection('2026-03-31');
    expect(projection.availableBalance.amount).toBe('5000000');
  });

  it('las compras de una tarjeta en una fecha salen como un solo pago que lleva a Tarjetas, y dejan sitio a los demás gastos', async () => {
    search = 'h=3m';
    const card = await createCard({ name: 'Tarjeta azul', feeKind: 'FIXED_MONTHLY', feeAmount: '18000' });
    for (const description of ['Mercado', 'Zapatos', 'Libro', 'Gafas']) {
      await services.cards.addPurchase({ cardId: card.id, description, amount: '600000', installments: 6, purchaseDate: '2026-03-02', firstDueDate: '2026-04-15' });
    }
    await services.scheduled.create({ description: 'Arriendo', amount: '400000', accountId, frequency: 'MONTHLY', startDate: '2026-03-20' });
    const projection = await services.summary.projection('2026-06-10');
    const april = projection.commitments.filter((c) => c.date === '2026-04-15');
    const installment = { cardId: card.id, cardName: 'Tarjeta azul', part: 'INSTALLMENT', hasInterest: true, overdue: false };
    expect(april.map((c) => c.card)).toEqual([installment, installment, installment, installment, { ...installment, part: 'FEE', hasInterest: false }]);
    const aprilTotal = april.reduce((a, c) => a + BigInt(c.amount.amount), 0n);

    await renderWithServices(<HomeScreen />, services);
    const list = within(await screen.findByRole('region', { name: 'Próximos compromisos' })).getByRole('list');
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('span span')?.textContent)).toEqual(['Arriendo', 'Pago de Tarjeta azul', 'Arriendo', 'Pago de Tarjeta azul', 'Arriendo']);
    const pay = within(rows[1]!).getByRole('link', { name: /^Pago de Tarjeta azul/ });
    expect(pay).toHaveAttribute('href', '/programados?tipo=tarjetas');
    expect(within(pay).getByText('15 abr 2026 · Bancolombia · 4 cuotas, intereses y manejo')).toBeInTheDocument();
    expect(within(pay).getByText(formatMoney(aprilTotal.toString()))).toBeInTheDocument();
  });

  it('sin tarjetas no la muestra', async () => {
    search = '';
    await renderWithServices(<HomeScreen />, services);
    await screen.findByRole('heading', { level: 1, name: 'Inicio' });
    expect(screen.queryByText('Deuda total en tarjetas')).toBeNull();
  });
});
