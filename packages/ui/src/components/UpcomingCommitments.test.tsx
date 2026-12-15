import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CommitmentCard, CommitmentView } from '../lib/types';
import { UpcomingCommitments } from './UpcomingCommitments';

const cop = (amount: string) => ({ amount, currency: 'COP' });
const names = new Map([['bc', 'Banco Uno']]);
const blue = (part: CommitmentCard['part'], hasInterest = false): CommitmentCard => ({ cardId: 'azul', cardName: 'Tarjeta azul', part, hasInterest, overdue: false });
const line = (description: string, amount: string, card?: CommitmentCard, date = '2026-12-18'): CommitmentView => ({
  scheduledExpenseId: description,
  description,
  accountId: 'bc',
  date,
  amount: cop(amount),
  ...(card && { card }),
});

const commitments: CommitmentView[] = [
  line('Arriendo', '900000', undefined, '2026-12-15'),
  line('Mercado (cuota 3/7)', '120460', blue('INSTALLMENT', true)),
  line('Zapatos (cuota 2/6)', '80000', blue('INSTALLMENT')),
  line('Libro (cuota 1/1)', '6000', blue('INSTALLMENT')),
  line('Gafas (cuota 4/4)', '100000', blue('INSTALLMENT', true)),
  line('Manejo Tarjeta azul (noviembre 2026)', '26000', blue('FEE')),
  line('Gimnasio', '80000', undefined, '2026-12-20'),
];

describe('UpcomingCommitments: pago por tarjeta', () => {
  it('muestra un enlace «Pago de Tarjeta azul» con la suma y lo que incluye, que lleva a Tarjetas', () => {
    render(<UpcomingCommitments commitments={commitments} accountNames={names} cardsHref="/programados?tipo=tarjetas" />);
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    const link = screen.getByRole('link', { name: /^Pago de Tarjeta azul/ });
    expect(link).toHaveAttribute('href', '/programados?tipo=tarjetas');
    expect(link).toHaveTextContent('Pago de Tarjeta azul');
    expect(within(link).getByText('18 dic 2026 · Banco Uno · 4 cuotas, intereses y manejo')).toBeInTheDocument();
    expect(within(link).getByText('$ 332.460')).toBeInTheDocument();
    // Los gastos que no son de tarjeta siguen igual y sin enlace.
    expect(within(items[0]!).getByText('Arriendo')).toBeInTheDocument();
    expect(within(items[0]!).queryByRole('link')).toBeNull();
    expect(within(items[2]!).getByText('Gimnasio')).toBeInTheDocument();
    expect(screen.queryByText('Mercado (cuota 3/7)')).toBeNull();
  });

  it('sin enlace de tarjetas (la web) el pago se ve como una fila normal', () => {
    render(<UpcomingCommitments commitments={commitments} accountNames={names} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Pago de Tarjeta azul')).toBeInTheDocument();
  });
});
