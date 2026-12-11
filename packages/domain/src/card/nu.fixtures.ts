import { Money } from '../money/money';
import { Allocation, CardPayment, createCardPayment } from './card-payment';
import { CardPurchase, CardPurchaseProps } from './card-purchase';
import { CreditCard, CreditCardProps } from './credit-card';

export const d = (s: string) => new Date(`${s}T00:00:00Z`);
export const cop = (n: bigint | number) => Money.of(n, 'COP');

/** Tarjeta tipo nu: sin cuota de manejo. */
export const nu = (o: Partial<CreditCardProps> = {}) =>
  CreditCard.create({
    id: 'c1',
    name: 'Credito nu',
    dueDay: 18,
    cutDay: 28,
    paymentAccountId: 'a1',
    fee: { kind: 'NONE' },
    feeStartMonth: '2026-10',
    ...o,
  });

/** Avance a cuenta de 1.000.000 a 8 cuotas, sin interés, con comisión de 5.000. */
export const avance = (o: Partial<CardPurchaseProps> = {}) =>
  CardPurchase.create({
    id: 'av',
    cardId: 'c1',
    description: 'Avance a cuenta',
    amount: cop(1_000_000),
    installments: 8,
    purchaseDate: d('2026-11-03'),
    firstDueDate: d('2026-12-18'),
    monthlyRatePpm: 0,
    paidInstallments: 0,
    commission: cop(5_000),
    ...o,
  });

/** Pago que solo abona `amount` a la comisión del avance. */
export const payC = (amount: bigint | number, seq = 1, purchaseId = 'av'): CardPayment => {
  const allocations: Allocation[] = [{ kind: 'COMMISSION', purchaseId, amount: cop(amount) }];
  return createCardPayment({
    id: `pc${seq}`,
    cardId: 'c1',
    seq,
    paidOn: d('2026-12-01'),
    fromAccountId: 'a1',
    total: cop(amount),
    allocations,
    transactionIds: [],
  });
};
