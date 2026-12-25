import { paymentsByMonth, upcomingPayments, type PaymentMonth, type UpcomingLine, type UpcomingPayment } from '@finanzas/domain';
import { todayISO, type CardMonthLineView, type CardMonthPaymentView, type CardMonthsView, type CardMonthView } from '@finanzas/ui';
import { isoDay, parseDay, type ServiceContext } from './support';

function toLineView(l: UpcomingLine): CardMonthLineView {
  return {
    kind: l.kind,
    amount: l.amount.amount.toString(),
    overdue: l.overdue,
    dueDate: l.dueDate ? isoDay(l.dueDate) : null,
    description: l.description ?? null,
    installment: l.installment ?? null,
    feeMonth: l.feeMonth ?? null,
  };
}

function toPaymentView(cardId: string, p: UpcomingPayment): CardMonthPaymentView {
  return {
    cardId,
    dueDate: isoDay(p.dueDate),
    total: p.total.amount.toString(),
    overdue: p.overdue.amount.toString(),
    notInMinimum: (p.notInMinimum?.amount ?? 0n).toString(),
    lines: p.lines.map(toLineView),
  };
}

/** Alto mínimo de la barra de un mes con algo por pagar: unos 2 px de los 112 del dibujo. */
const MIN_BAR_PCT = 2;

/** Los meses con el alto de su barra respecto del más alto, en décimas de porcentaje: solo para dibujar. */
function toMonthViews(months: readonly PaymentMonth[], viewOf: (payment: UpcomingPayment) => CardMonthPaymentView): CardMonthView[] {
  const max = months.reduce((top, m) => (m.total.amount > top ? m.total.amount : top), 1n);
  return months.map((m) => ({
    month: m.month,
    total: m.total.amount.toString(),
    overdue: m.overdue.amount.toString(),
    // Un mes con algo por pagar nunca se ve como uno en $0.
    barPct: m.total.amount > 0n ? Math.max(Number((m.total.amount * 1_000n) / max) / 10, MIN_BAR_PCT) : 0,
    payments: m.cards.map((c) => viewOf(c.payment)),
  }));
}

/**
 * «Próximos meses»: cuánto se calcula pagar de tarjeta cada mes. Solo lee, y solo cuando se abre la vista: ni Inicio ni
 * la lista de tarjetas lo calculan.
 */
export class CardMonthsService {
  constructor(private readonly ctx: Pick<ServiceContext, 'cards' | 'purchases' | 'cardPayments' | 'now'>) {}

  async load(): Promise<CardMonthsView> {
    const [cards, purchases, payments] = await Promise.all([this.ctx.cards.findAll(), this.ctx.purchases.findAll(), this.ctx.cardPayments.findAll()]);
    const today = parseDay(todayISO(this.ctx.now()));
    const calculated: { cardId: string; payments: UpcomingPayment[] }[] = [];
    const unchecked: string[] = [];
    // Cada pago se pasa a vista una sola vez: lo usan la tarjeta y «Todas».
    const views = new Map<UpcomingPayment, CardMonthPaymentView>();
    for (const card of cards) {
      // Cada tarjeta por aparte: los datos dañados de una no esconden las demás.
      try {
        const upcoming = upcomingPayments(card, purchases, payments, today);
        for (const p of upcoming) views.set(p, toPaymentView(card.id, p));
        calculated.push({ cardId: card.id, payments: upcoming });
      } catch {
        unchecked.push(card.id);
      }
    }
    const viewOf = (p: UpcomingPayment) => views.get(p)!;
    return {
      all: toMonthViews(paymentsByMonth(calculated), viewOf),
      byCard: new Map(calculated.map((c) => [c.cardId, toMonthViews(paymentsByMonth([c]), viewOf)])),
      unchecked,
    };
  }
}
