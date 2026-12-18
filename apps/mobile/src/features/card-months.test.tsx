import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { makeServices, renderWithServices } from '@/test-utils';
import { ScheduledPage } from './ScheduledPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/programados',
  useSearchParams: () => new URLSearchParams('tipo=tarjetas'),
}));

it('Programados → Tarjetas: «Próximos meses» calcula solo al abrir y empieza con el pago mínimo de la tarjeta', async () => {
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  const services = await makeServices(new Date('2026-12-10T15:00:00Z'));
  await services.accounts.create({ name: 'Banco Uno', type: 'BANK', initialBalance: '900000' });
  const accountId = (await services.accounts.list())[0]!.id;
  await services.cards.createCard({ name: 'Visa Azul', dueDay: 18, cutDay: 5, paymentAccountId: accountId, feeKind: 'NONE' });
  const cardId = (await services.cards.list())[0]!.id;
  await services.cards.addPurchase({ cardId, description: 'Silla', amount: '200000', installments: 2, purchaseDate: '2026-12-01', firstDueDate: '2026-12-18' });
  const load = vi.spyOn(services.cardMonths, 'load');
  await renderWithServices(<ScheduledPage />, services);
  const button = await screen.findByRole('button', { name: 'Próximos meses de Visa Azul' });
  expect(load).not.toHaveBeenCalled();
  const minimum = (await services.cards.list())[0]!.statement!.minimumPayment;
  expect(minimum).toBe('100000');
  await userEvent.click(button);
  expect(await screen.findByText('Más o menos $100.000')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Diciembre, más o menos $100.000' })).toHaveAttribute('aria-pressed', 'true');
});
