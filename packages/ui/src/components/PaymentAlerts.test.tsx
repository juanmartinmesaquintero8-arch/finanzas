import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CardPaymentAlert } from '../lib/payment-alerts';
import { PaymentAlerts } from './PaymentAlerts';

const TODAY = '2026-12-15';
const alert = (name: string, over: Partial<CardPaymentAlert> = {}): CardPaymentAlert => ({
  cardId: name.toLowerCase(), cardName: name, dueDate: '2026-12-18', daysLeft: 3, overdue: false, minimumPayment: '136000', ...over,
});
const show = (alerts: CardPaymentAlert[]) => render(<PaymentAlerts alerts={alerts} today={TODAY} payHref={(id) => `/pagar/${id}`} />);

describe('PaymentAlerts', () => {
  it('sin avisos no ocupa espacio', () => {
    expect(show([]).container).toBeEmptyDOMElement();
  });

  it('dice qué tarjeta, cuándo vence y el pago mínimo, y el botón lleva a pagarla', () => {
    show([alert('Azul')]);
    const region = screen.getByRole('region', { name: 'Pagos de tarjeta' });
    const item = within(region).getByRole('listitem');
    expect(item).toHaveTextContent('Azul vence en 3 días');
    expect(item).toHaveTextContent('Pago mínimo $136.000');
    const link = within(item).getByRole('link', { name: 'Pagar tarjeta Azul' });
    expect(link).toHaveAttribute('href', '/pagar/azul');
    expect(link).toHaveTextContent('Pagar');
  });

  it('lo vencido se distingue con palabras y con otro ícono, no solo con color', () => {
    const { container } = show([alert('Roja', { overdue: true, daysLeft: -3, dueDate: '2026-12-12' }), alert('Azul')]);
    const [late, soon] = screen.getAllByRole('listitem');
    expect(late).toHaveTextContent('Roja venció el 12 dic');
    expect(soon).toHaveTextContent('Azul vence en 3 días');
    const icons = [...container.querySelectorAll('li svg')];
    expect(icons).toHaveLength(2);
    expect(icons[0]!.innerHTML).not.toBe(icons[1]!.innerHTML);
    for (const icon of icons) expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('no interrumpe al lector de pantalla cada vez que se abre Inicio', () => {
    show([alert('Azul')]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('con dos tarjetas se ven las dos, en el orden recibido', () => {
    show([alert('Roja'), alert('Azul')]);
    expect(screen.getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['Pagar tarjeta Roja', 'Pagar tarjeta Azul']);
    expect(screen.queryByText(/^Ver /)).toBeNull();
  });

  it.each([
    [3, 'Ver 1 tarjeta más'],
    [5, 'Ver 3 tarjetas más'],
  ])('con %i tarjetas muestra las dos más urgentes y guarda las demás tras «%s»', async (count, label) => {
    show(Array.from({ length: count }, (_, i) => alert(`T${i}`)));
    expect(screen.getByRole('link', { name: 'Pagar tarjeta T1' })).toBeVisible();
    expect(screen.getByText(`Pagar`, { selector: '[aria-label="Pagar tarjeta T2"]' })).not.toBeVisible();
    await userEvent.click(screen.getByText(label));
    expect(screen.getByRole('link', { name: 'Pagar tarjeta T2' })).toBeVisible();
  });
});
