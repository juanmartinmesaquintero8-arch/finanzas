import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServices, type AppServices } from '@/application/create-services';
import { openFinanzasDb } from '@/data/database';
import { renderWithServices } from '@/test-utils';
import { HomeScreen } from './HomeScreen';
import { ScheduledPage } from './ScheduledPage';

let search = '';
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(search),
}));

let services: AppServices;
let now: Date;
let accountId = '';
let cardId = '';

beforeEach(async () => {
  search = '';
  router.replace.mockReset();
  now = new Date('2026-11-10T15:00:00Z');
  let seq = 0;
  services = createServices({ db: await openFinanzasDb(`alerts-ui-${Math.random()}`), now: () => now, newId: () => `id-${++seq}` });
  await services.accounts.create({ name: 'Banco Uno', type: 'BANK', initialBalance: '5000000' });
  accountId = (await services.accounts.list())[0]!.id;
  await services.cards.createCard({ name: 'Visa Azul', dueDay: 18, cutDay: 28, paymentAccountId: accountId, feeKind: 'NONE' });
  cardId = (await services.cards.list())[0]!.id;
  await services.cards.addPurchase({ cardId, description: 'Silla', amount: '200000', installments: 2, purchaseDate: '2026-11-10', firstDueDate: '2026-12-18', withoutInterest: true });
});

const banner = () => screen.queryByRole('region', { name: 'Pagos de tarjeta' });

describe('Inicio: aviso de pago de tarjeta', () => {
  it('avisa antes de todo lo demás, su botón lleva a pagar esa tarjeta y desaparece al pagar', async () => {
    now = new Date('2026-12-15T15:00:00Z');
    await renderWithServices(<HomeScreen />, services);
    const region = await screen.findByRole('region', { name: 'Pagos de tarjeta' });
    expect(region).toHaveTextContent('Visa Azul vence en 3 días');
    expect(region).toHaveTextContent('Pago mínimo $100.000');
    expect(within(region).getByRole('link', { name: 'Pagar tarjeta Visa Azul' })).toHaveAttribute('href', `/programados?tipo=tarjetas&pagar=${cardId}`);
    expect(region.compareDocumentPosition(screen.getByText('Saldo Real Disponible')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => void (await services.cards.payCard(cardId, { paymentId: 'pago-1', amount: '100000', paidOn: '2026-12-15', fromAccountId: accountId })));
    await vi.waitFor(() => expect(banner()).toBeNull());
  });

  it('con la fecha lejos no hay aviso; si la app quedó abierta, al volver otro día aparece', async () => {
    now = new Date('2026-12-12T15:00:00Z');
    await renderWithServices(<HomeScreen />, services);
    await screen.findByText('Saldo Real Disponible');
    expect(banner()).toBeNull();
    now = new Date('2026-12-18T15:00:00Z');
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('vence hoy')).toBeInTheDocument();
  });

  it('si pasa la medianoche con la app a la vista, se actualiza sola', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      now = new Date('2026-12-18T04:59:30Z'); // 17 de diciembre, 11:59 p. m. en Colombia.
      await renderWithServices(<HomeScreen />, services);
      expect(await screen.findByText('vence mañana')).toBeInTheDocument();
      now = new Date('2026-12-18T05:00:30Z');
      act(() => void vi.advanceTimersByTime(60_000));
      expect(await screen.findByText('vence hoy')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('si el aviso no se puede calcular, lo dice y el resto de Inicio sigue funcionando', async () => {
    vi.spyOn(services.summary, 'paymentAlerts').mockRejectedValue(new Error('sin cálculo'));
    await renderWithServices(<HomeScreen />, services);
    expect(await screen.findByText('Saldo Real Disponible')).toBeInTheDocument();
    expect(banner()).toHaveTextContent('No pudimos revisar tus pagos de tarjeta. Míralos en Tarjetas.');
    expect(within(banner()!).getByRole('link', { name: 'Ver Tarjetas' })).toHaveAttribute('href', '/programados?tipo=tarjetas');
  });

  it('si los datos dañados de una tarjeta impiden calcular el saldo, los avisos de pago siguen a la vista', async () => {
    now = new Date('2026-12-15T15:00:00Z');
    vi.spyOn(services.summary, 'projection').mockRejectedValue(new Error('datos dañados'));
    await renderWithServices(<HomeScreen />, services);
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos leer tus datos. Intenta de nuevo.');
    expect(await screen.findByRole('region', { name: 'Pagos de tarjeta' })).toHaveTextContent('Visa Azul vence en 3 días');
  });
});

describe('Programados: llegar desde el aviso', () => {
  it('abre «Pagar tarjeta» y limpia la dirección, para que recargar o volver atrás no lo abra otra vez', async () => {
    now = new Date('2026-12-15T15:00:00Z');
    search = `tipo=tarjetas&pagar=${cardId}`;
    await renderWithServices(<ScheduledPage />, services);
    expect(await screen.findByLabelText('¿Cuánto pagaste?')).toBeInTheDocument();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/programados?tipo=tarjetas', { scroll: false });
  });

  it('sin «pagar» en la dirección, muestra la lista y no toca la dirección', async () => {
    search = 'tipo=tarjetas';
    await renderWithServices(<ScheduledPage />, services);
    expect(await screen.findByRole('heading', { name: 'Visa Azul' })).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe('Programados: si no se puede leer', () => {
  it('lo dice, en vez de quedarse en «Cargando…»', async () => {
    search = 'tipo=tarjetas';
    vi.spyOn(services.cards, 'list').mockRejectedValue(new Error('datos dañados'));
    await renderWithServices(<ScheduledPage />, services);
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos leer tus datos. Intenta de nuevo.');
  });
});

describe('Programados: «Recordarme el pago»', () => {
  it('descarga el archivo de calendario de la tarjeta', async () => {
    const createObjectURL = vi.fn((_: Blob) => 'blob:recordatorio');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    search = 'tipo=tarjetas';
    await renderWithServices(<ScheduledPage />, services);
    await userEvent.click(await screen.findByRole('button', { name: 'Recordarme el pago de Visa Azul' }));
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('recordatorio-pago-visa-azul.ics');
    expect(createObjectURL.mock.calls[0]![0].type).toBe('text/calendar;charset=utf-8');
    expect(screen.getByText(/guárdalo en tu calendario/)).toBeInTheDocument();
    click.mockRestore();
  });
});
