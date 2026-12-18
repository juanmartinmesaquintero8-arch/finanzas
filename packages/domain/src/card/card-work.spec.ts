import { cardCommitmentsWithPayments, cardDue, maxPayment, purchaseBalances } from './card-due';
import { CardPayment, createCardPayment } from './card-payment';
import { cardStatement } from './card-statement';
import { avance, cop, d, nu } from './nu.fixtures';
import { paymentPreview } from './payment-allocation';
import { upcomingPayments } from './upcoming-payments';

const PURCHASES = 40;
const PAYMENTS = 60;

/**
 * Cuenta trabajo, no tiempo: cuántas veces se abre el reparto de un pago. Calcular las cuotas abre cada pago una vez
 * por compra; nada más puede volver a recorrer todos los pagos por cada compra (ni la comisión, ni un segundo cálculo
 * de las mismas cuotas). Lo que se hace una vez por tarjeta suma solo unas pocas vueltas a los pagos.
 */
const LIMIT = PURCHASES * PAYMENTS + 5 * PAYMENTS;

describe('trabajo de los cálculos de la tarjeta', () => {
  const card = nu({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) }, feeStartMonth: '2026-11' });
  const purchases = Array.from({ length: PURCHASES }, (_, i) => avance({ id: `p${i}`, commission: i % 2 === 0 ? cop(5_000) : undefined }));
  const on = d('2026-12-05');
  let opened = 0;
  const payments: CardPayment[] = Array.from({ length: PAYMENTS }, (_, i) => {
    const payment = createCardPayment({
      id: `x${i}`,
      cardId: 'c1',
      seq: i + 1,
      paidOn: d('2026-12-01'),
      fromAccountId: 'a1',
      total: cop(100),
      allocations: [{ kind: 'INSTALLMENT', purchaseId: `p${i % PURCHASES}`, number: 1, interest: cop(0), capital: cop(100) }],
      transactionIds: [],
    });
    return {
      ...payment,
      get allocations() {
        opened++;
        return payment.allocations;
      },
    };
  });

  it.each([
    ['cardDue', () => cardDue(card, purchases, payments, on)],
    ['purchaseBalances', () => purchaseBalances(card, purchases, payments, on)],
    ['maxPayment', () => maxPayment(card, purchases, payments, on)],
    ['cardStatement', () => cardStatement(card, purchases, payments, on)],
    ['paymentPreview', () => paymentPreview(card, purchases, payments, on, cop(50_000))],
    ['upcomingPayments', () => upcomingPayments(card, purchases, payments, on)],
    ['cardCommitmentsWithPayments', () => cardCommitmentsWithPayments([card], purchases, payments, on, d('2027-12-01'))],
  ])('%s recorre los pagos como mucho una vez por compra', (_, run) => {
    opened = 0;
    run();
    expect(opened).toBeGreaterThan(0);
    expect(opened).toBeLessThanOrEqual(LIMIT);
  });
});

it('un pago repartido en muchas compras no se recorre entero por cada compra', () => {
  const count = 200;
  const purchases = Array.from({ length: count }, (_, i) => avance({ id: `p${i}` }));
  const on = d('2026-12-05');
  let read = 0;
  const payment = createCardPayment({
    id: 'x1',
    cardId: 'c1',
    seq: 1,
    paidOn: d('2026-12-01'),
    fromAccountId: 'a1',
    total: cop(100 * count),
    allocations: purchases.map((p) => ({ kind: 'INSTALLMENT' as const, purchaseId: p.id, number: 1, interest: cop(0), capital: cop(100) })),
    transactionIds: [],
  });
  const allocations = payment.allocations.map((a) => Object.defineProperty({ ...a }, 'kind', { enumerable: true, get: () => (read++, a.kind) }));
  const payments: CardPayment[] = [{ ...payment, allocations }];
  const result = upcomingPayments(nu(), purchases, payments, on);
  expect(result[0].lines.filter((l) => l.kind === 'CAPITAL')).toHaveLength(count);
  // Unas pocas lecturas por parte del pago, no una por cada compra de la tarjeta (serían 40.000 o más).
  expect(read).toBeLessThanOrEqual(15 * count);
});
