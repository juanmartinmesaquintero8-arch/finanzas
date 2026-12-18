import { bench, describe } from 'vitest';
import { Money } from '../money/money';
import { cardSnapshot, maxPayment } from './card-due';
import { allocationAmount, createCardPayment, type Allocation, type CardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardStatement } from './card-statement';
import { buildInstallmentPlan } from './installments';
import { cop, d, nu } from './nu.fixtures';
import { paymentPreview } from './payment-allocation';
import { paymentsByMonth, upcomingPayments } from './upcoming-payments';

const card = nu();
const ON = d('2026-11-01');

const purchasesOf = (count: number): CardPurchase[] =>
  Array.from({ length: count }, (_, i) =>
    CardPurchase.create({
      id: `p${i}`,
      cardId: 'c1',
      description: 'Compra',
      amount: cop(1_200_000 + i),
      installments: 12,
      monthlyRatePpm: 20_000,
      purchaseDate: new Date(Date.UTC(2026, 0, 1 + (i % 28))),
      firstDueDate: d('2026-02-18'),
      paidInstallments: 0,
      dueDayAnchor: 18,
    }),
  );

const payment = (seq: number, month: number, allocations: Allocation[]): CardPayment =>
  createCardPayment({
    id: `x${seq}`,
    cardId: 'c1',
    seq,
    paidOn: new Date(Date.UTC(2026, 1 + month, 18)),
    fromAccountId: 'a1',
    total: Money.sum(allocations.map(allocationAmount), 'COP'),
    allocations,
    transactionIds: [],
  });

/** 9 pagos, uno por mes: cada uno paga la cuota de ese mes de todas las compras. */
function monthlyPayments(purchases: readonly CardPurchase[]): CardPayment[] {
  const plans = purchases.map(buildInstallmentPlan);
  return Array.from({ length: 9 }, (_, k) =>
    payment(
      k + 1,
      k,
      purchases.map((p, i) => ({ kind: 'INSTALLMENT', purchaseId: p.id, number: k + 1, interest: plans[i][k].interest, capital: plans[i][k].capital })),
    ),
  );
}

/** Muchos pagos pequeños, cada uno a una sola compra. */
const smallPayments = (count: number, purchases: number): CardPayment[] =>
  Array.from({ length: count }, (_, j) => {
    const k = Math.floor((j * 9) / count);
    return payment(j + 1, k, [{ kind: 'INSTALLMENT', purchaseId: `p${j % purchases}`, number: k + 1, interest: cop(0), capital: cop(100) }]);
  });

// Los topes (5.000 compras, 20.000 pagos) no están aquí porque tardan demasiado para una corrida normal.
describe.each([
  ['30 compras y 9 pagos', purchasesOf(30), undefined],
  ['200 compras y 9 pagos', purchasesOf(200), undefined],
  ['1.000 compras y 9 pagos', purchasesOf(1_000), undefined],
  ['100 compras y 3.000 pagos', purchasesOf(100), 3_000],
])('tarjeta con %s', (_, purchases, small) => {
  const payments = small === undefined ? monthlyPayments(purchases) : smallPayments(small, purchases.length);

  bench('pago máximo', () => {
    maxPayment(card, purchases, payments, ON);
  });

  bench('resumen, desglose y pago máximo con un solo cálculo', () => {
    const snapshot = cardSnapshot(card, purchases, payments, ON);
    cardStatement(card, purchases, payments, ON, 'COP', snapshot);
    paymentPreview(card, purchases, payments, ON, cop(50_000), snapshot);
    maxPayment(card, purchases, payments, ON, 'COP', snapshot);
  });
});

// Pagar el máximo reparte en todas las compras: su costo debe crecer en línea con ellas, no al cuadrado.
describe.each([
  ['1.000 compras', purchasesOf(1_000)],
  ['2.000 compras', purchasesOf(2_000)],
  ['4.000 compras', purchasesOf(4_000)],
])('desglose del pago máximo con %s', (_, purchases) => {
  const none: CardPayment[] = [];
  const snapshot = cardSnapshot(card, purchases, none, ON);
  const max = maxPayment(card, purchases, none, ON, 'COP', snapshot);

  bench('desglose del pago máximo', () => {
    paymentPreview(card, purchases, none, ON, max, snapshot);
  });
});

// «Próximos meses»: se calcula al abrir la vista; con 1.000 compras a 72 cuotas (el máximo) debe sentirse inmediato.
describe('próximos meses de 1.000 compras', () => {
  const short = purchasesOf(1_000);
  const paid = monthlyPayments(short);
  const long = short.map((p) => CardPurchase.create({ ...p.toProps(), installments: 72 }));

  bench('a 12 cuotas, con 9 pagos', () => {
    paymentsByMonth([{ cardId: 'c1', payments: upcomingPayments(card, short, paid, ON) }]);
  });

  bench('a 72 cuotas, sin pagos', () => {
    paymentsByMonth([{ cardId: 'c1', payments: upcomingPayments(card, long, [], ON) }]);
  });
});
