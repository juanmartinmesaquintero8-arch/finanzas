import { DomainValidationError } from '../shared/domain-validation.error';
import { CardSnapshot, cardSnapshot, maxPayment } from './card-due';
import { CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';
import { avance, cop, d, nu } from './nu.fixtures';
import { paymentPreview } from './payment-allocation';

type Args = [card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date];

const card = nu({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) }, feeStartMonth: '2026-11' });
const purchases = [avance({ monthlyRatePpm: 20_000 }), avance({ id: 'tv', commission: undefined })];
const paidOn = d('2026-12-01');
const payments = [
  createCardPayment({
    id: 'x1',
    cardId: 'c1',
    seq: 1,
    paidOn,
    fromAccountId: 'a1',
    total: cop(400_000),
    allocations: paymentPreview(card, purchases, [], paidOn, cop(400_000)).allocations,
    transactionIds: [],
  }),
];
const on = d('2027-01-05');

describe.each<[string, (args: Args, snapshot?: CardSnapshot) => unknown]>([
  ['maxPayment', (args, snapshot) => maxPayment(...args, 'COP', snapshot)],
  ['cardStatement', (args, snapshot) => cardStatement(...args, 'COP', snapshot)],
  ['paymentPreview', (args, snapshot) => paymentPreview(...args, cop(50_000), snapshot)],
])('%s con un cálculo ya hecho', (_, run) => {
  it('da lo mismo que sin él', () => {
    const args: Args = [card, purchases, payments, on];
    expect(run(args, cardSnapshot(...args))).toEqual(run(args));
  });

  it('el día se compara por valor: sirve otra fecha del mismo día', () => {
    const snapshot = cardSnapshot(card, purchases, payments, on);
    const args: Args = [card, purchases, payments, new Date('2027-01-05T15:30:00Z')];
    expect(run(args, snapshot)).toEqual(run(args));
  });

  it.each<[string, Args]>([
    ['otro día', [card, purchases, payments, d('2027-01-06')]],
    ['otra tarjeta', [nu({ id: 'c2' }), purchases, payments, on]],
    ['otras compras', [card, purchases.slice(0, 1), payments, on]],
    ['otros pagos', [card, purchases, [], on]],
  ])('falla si es de %s', (_case, other) => {
    const call = () => run([card, purchases, payments, on], cardSnapshot(...other));
    expect(call).toThrow('cardSnapshot');
    // Es un error de programación, no un mensaje para el usuario.
    expect(call).not.toThrow(DomainValidationError);
  });
});
