import { createHash } from 'node:crypto';
import { Money } from '../money/money';
import { addDaysUTC } from '../shared/date';
import { Allocation, CardPayment, createCardPayment } from './card-payment';
import { CardPurchase } from './card-purchase';
import { cardDebtWithPayments } from './card-due';
import { purchaseSchedule } from './purchase-schedule';
import { cardStatement } from './card-statement';
import { CreditCard } from './credit-card';

/** Un pago guardado, tal como queda en la base: su reparto ya decidido. */
export interface FrozenPayment {
  seq: number;
  paidOn: string;
  total: string;
  extraMode?: 'SHORTEN' | 'LOWER';
  allocations: (
    | ['I', string, number, string, string]
    | ['E', string, string]
    | ['C', string, string]
    | ['F', string, string]
  )[];
}

const cop = (v: string | bigint) => Money.of(BigInt(v), 'COP');

export function freeze(p: CardPayment): FrozenPayment {
  return {
    seq: p.seq,
    paidOn: p.paidOn.toISOString().slice(0, 10),
    total: p.total.amount.toString(),
    ...(p.extraMode ? { extraMode: p.extraMode } : {}),
    allocations: p.allocations.map((a) =>
      a.kind === 'INSTALLMENT'
        ? ['I', a.purchaseId, a.number, a.interest.amount.toString(), a.capital.amount.toString()]
        : a.kind === 'EXTRA'
          ? ['E', a.purchaseId, a.capital.amount.toString()]
          : a.kind === 'COMMISSION'
            ? ['C', a.purchaseId, a.amount.amount.toString()]
            : ['F', a.month, a.amount.amount.toString()],
    ),
  };
}

export function thaw(f: FrozenPayment, cardId: string): CardPayment {
  const allocations: Allocation[] = f.allocations.map((a) =>
    a[0] === 'I'
      ? { kind: 'INSTALLMENT', purchaseId: a[1], number: a[2], interest: cop(a[3]), capital: cop(a[4]) }
      : a[0] === 'E'
        ? { kind: 'EXTRA', purchaseId: a[1], capital: cop(a[2]) }
        : a[0] === 'C'
          ? { kind: 'COMMISSION', purchaseId: a[1], amount: cop(a[2]) }
          : { kind: 'FEE', month: a[1], amount: cop(a[2]) },
  );
  return createCardPayment({
    id: `x${f.seq}`,
    cardId,
    seq: f.seq,
    paidOn: new Date(`${f.paidOn}T00:00:00Z`),
    fromAccountId: 'a1',
    total: cop(f.total),
    ...(f.extraMode ? { extraMode: f.extraMode } : {}),
    allocations,
    transactionIds: [],
  });
}

/**
 * Todo lo que la app muestra de la tarjeta, en texto: extracto (mínimo, total, intereses, adelanto), deuda y cada cuota
 * de cada compra, el día de cada pago y 40 y 100 días después del último. Su huella cambia si cambia una sola cifra.
 */
export function figuresDigest(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[]): string {
  const last = payments[payments.length - 1]?.paidOn ?? new Date(Date.UTC(2026, 1, 1));
  const days = [...payments.map((p) => p.paidOn), addDaysUTC(last, 40), addDaysUTC(last, 100)];
  const lines: string[] = [];
  for (const day of days) {
    const s = cardStatement(card, purchases, payments, day);
    lines.push([day.toISOString().slice(0, 10), s.minimumPayment.amount, s.totalPayment.amount, s.interest.amount, s.installments.amount, s.advance.amount].join(','));
    lines.push(String(cardDebtWithPayments([card], purchases, payments).amount));
    for (const p of purchases.filter((x) => !x.isClosed)) {
      for (const r of purchaseSchedule(p, payments, card.cutDay, day, card.dueDay)) {
        lines.push([p.id, r.number, r.dueDate.toISOString().slice(0, 10), r.capitalDue.amount, r.interestDue.amount, r.capitalPaid.amount, r.interestPaid.amount, r.capitalAdvanced.amount].join(','));
      }
    }
  }
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
