import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CardsApi } from '../lib/cards';
import type { Account, CardView } from '../lib/types';
import { CardsScreen } from './CardsScreen';

// «Recordarme el pago» en cada tarjeta, y abrir la pantalla directo en «Pagar tarjeta» desde el aviso de Inicio.

const TODAY = '2026-12-15';
const HELP = 'Abre el archivo que se descargó y guárdalo en tu calendario: son tres recordatorios. Si cambia el día de pago o lo descargas otra vez, borra primero los tres anteriores.';
const accounts: Account[] = [{ id: 'b1', name: 'Banco Uno', type: 'BANK', initialBalance: { amount: '0', currency: 'COP' } }];
const card = (over: Partial<CardView> = {}): CardView => ({
  id: 'c1', name: 'Azul', dueDay: 18, cutDay: 28, paymentAccountId: 'b1', feeKind: 'NONE', feeAmount: null, rateBasis: null, rateText: null,
  monthlyRatePpm: 0, chargesInterest: false, debt: '0', purchases: [], pendingFees: [], lastPaidFeeMonth: null, overdue: '0', lastCardPayment: null,
  payable: false, statement: null, nextDueDate: '2026-12-18', ...over,
});
const api = { paymentShortcuts: vi.fn().mockResolvedValue({ ok: true, thisMonth: '136000', max: '500000' }) } as unknown as CardsApi;
const show = (cards: CardView[], props: Partial<Parameters<typeof CardsScreen>[0]> = {}) =>
  render(<CardsScreen cards={cards} accounts={accounts} today={TODAY} api={api} {...props} />);

describe('Recordarme el pago', () => {
  it('está en cada tarjeta, aunque hoy no haya nada que pagar, y entrega la tarjeta que se tocó', async () => {
    const onRemindPayment = vi.fn();
    show([card(), card({ id: 'c2', name: 'Roja' })], { onRemindPayment });
    await userEvent.click(screen.getByRole('button', { name: 'Recordarme el pago de Roja' }));
    expect(onRemindPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'c2' }));
    expect(screen.getByRole('button', { name: 'Recordarme el pago de Azul' })).toHaveTextContent('Recordarme el pago');
  });

  it('después de tocarlo explica qué hacer, solo en esa tarjeta, y lo anuncia sin decir que quedó guardado', async () => {
    show([card(), card({ id: 'c2', name: 'Roja' })], { onRemindPayment: vi.fn() });
    const [blue, red] = screen.getAllByRole('listitem');
    // La zona que se anuncia ya existe antes de tocar: así el lector de pantalla lee el texto cuando aparece.
    expect(within(blue!).getByRole('status')).toBeEmptyDOMElement();
    await userEvent.click(within(blue!).getByRole('button', { name: /^Recordarme el pago/ }));
    expect(within(blue!).getByRole('status')).toHaveTextContent(HELP);
    expect(within(red!).getByRole('status')).toBeEmptyDOMElement();
  });

  it('si no se puede descargar, lo dice y no muestra las instrucciones; al reintentar, sí', async () => {
    const onRemindPayment = vi.fn().mockImplementationOnce(() => {
      throw new Error('sin descargas');
    });
    show([card()], { onRemindPayment });
    const button = screen.getByRole('button', { name: 'Recordarme el pago de Azul' });
    await userEvent.click(button);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos crear el recordatorio. Intenta de nuevo.');
    expect(screen.queryByText(HELP)).toBeNull();
    await userEvent.click(button);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(HELP)).toBeInTheDocument();
  });

  it('sin la función (la web), el botón no aparece', () => {
    show([card()]);
    expect(screen.queryByRole('button', { name: /Recordarme/ })).toBeNull();
  });
});

describe('abrir directo en «Pagar tarjeta»', () => {
  const statement = { dueDate: '2026-12-18', period: null, installments: '136000', interest: '0', fees: '0', commissions: '0', advance: '0', minimumPayment: '136000', totalPayment: '500000' };
  const red = card({ id: 'c2', name: 'Roja', payable: true, statement });

  it('abre el pago de la tarjeta pedida, y cancelar vuelve a la lista', async () => {
    show([card(), red], { initialPayCardId: 'c2' });
    expect(await screen.findByLabelText('¿Cuánto pagaste?')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Roja/ })).toBeInTheDocument();
    // El lector de pantalla empieza en el formulario, no arriba de la página.
    expect(screen.getByRole('form', { name: 'Pagar tarjeta Roja' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['ya no hay nada que pagar', 'c1'],
    ['la tarjeta ya no existe', 'otra'],
  ])('si %s, muestra la lista', (_, id) => {
    show([card(), red], { initialPayCardId: id });
    expect(screen.getByRole('button', { name: 'Agregar tarjeta' })).toBeInTheDocument();
  });
});
