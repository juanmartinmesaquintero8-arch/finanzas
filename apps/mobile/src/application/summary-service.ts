import {
  BalanceCalculator,
  ProjectionEngine,
  cardCommitmentsWithPayments,
  comparePaymentAlerts,
  paymentAlert,
  startOfDayUTC,
  type Account,
  type BalanceSnapshot,
  type CardPayment,
  type CardPurchase,
  type CreditCard,
  type ScheduledExpense,
  type ScheduledIncome,
} from '@finanzas/domain';
import { todayISO, type CardPaymentAlert, type ProjectionWithIncome } from '@finanzas/ui';
import { cardOnDay } from './card-on-day';
import { commitmentView } from './commitment-view';
import { CURRENCY, isoDay, parseDay, type ServiceContext } from './support';

interface Base {
  accounts: Account[];
  snapshot: BalanceSnapshot;
  scheduled: ScheduledExpense[];
  incomes: ScheduledIncome[];
  cards: CreditCard[];
  purchases: CardPurchase[];
  cardPayments: CardPayment[];
}

/**
 * Resumen y proyección (Saldo Real Disponible). Los cálculos se memoizan por versión de datos:
 * se invalidan solos cuando cualquier servicio escribe (ChangeBus), y cambiar de horizonte
 * reutiliza los saldos ya calculados.
 */
export class SummaryService {
  private readonly calculator = new BalanceCalculator(CURRENCY);
  private readonly engine = new ProjectionEngine(CURRENCY);
  private version = -1;
  private base?: Promise<Base>;
  private projections = new Map<string, Promise<ProjectionWithIncome>>();
  /** Avisos de pago por día. */
  private alerts = new Map<string, Promise<CardPaymentAlert[]>>();

  constructor(private readonly ctx: ServiceContext) {}

  projection(to: string): Promise<ProjectionWithIncome> {
    this.syncVersion();
    const from = parseDay(todayISO(this.ctx.now()));
    const target = parseDay(to);
    const cutoff = target.getTime() < from.getTime() ? from : target;
    const key = `${isoDay(from)}:${isoDay(cutoff)}`;
    let cached = this.projections.get(key);
    if (!cached) {
      cached = this.compute(from, cutoff);
      this.projections.set(key, cached);
    }
    return cached;
  }

  /** Tarjetas con un pago vencido o que vence pronto, en orden de urgencia. Usa lo ya leído para la proyección. */
  paymentAlerts(): Promise<CardPaymentAlert[]> {
    this.syncVersion();
    const day = todayISO(this.ctx.now());
    let cached = this.alerts.get(day);
    if (!cached) {
      cached = this.computeAlerts(parseDay(day));
      this.alerts.set(day, cached);
    }
    return cached;
  }

  private async computeAlerts(today: Date): Promise<CardPaymentAlert[]> {
    const { cards, purchases, cardPayments } = await this.loadBase();
    return cards
      .flatMap((card) => {
        const { snapshot, statement } = cardOnDay(card, purchases, cardPayments, today);
        const alert = paymentAlert(snapshot.due, today);
        return alert ? [{ card, alert, minimum: statement.minimumPayment }] : [];
      })
      .sort((a, b) => comparePaymentAlerts(a.alert, b.alert) || a.card.name.localeCompare(b.card.name, 'es'))
      .map(({ card, alert, minimum }) => ({
        cardId: card.id,
        cardName: card.name,
        dueDate: isoDay(alert.dueDate),
        daysLeft: alert.daysLeft,
        overdue: alert.overdue,
        minimumPayment: minimum.amount.toString(),
      }));
  }

  private syncVersion(): void {
    if (this.version === this.ctx.bus.version) return;
    this.version = this.ctx.bus.version;
    this.base = undefined;
    this.projections = new Map();
    this.alerts = new Map();
  }

  private loadBase(): Promise<Base> {
    this.base ??= (async () => {
      const [accounts, deltas, scheduled, incomes, cards, purchases, cardPayments] = await Promise.all([
        this.ctx.accounts.findAll(),
        this.ctx.transactions.balanceDeltas(),
        this.ctx.scheduled.findAll(),
        this.ctx.scheduledIncomes.findAll(),
        this.ctx.cards.findAll(),
        this.ctx.purchases.findAll(),
        this.ctx.cardPayments.findAll(),
      ]);
      return { accounts, snapshot: this.calculator.fromTotals(accounts, deltas), scheduled, incomes, cards, purchases, cardPayments };
    })();
    return this.base;
  }

  private async compute(from: Date, to: Date): Promise<ProjectionWithIncome> {
    const { accounts, snapshot, scheduled, incomes, cards, purchases, cardPayments } = await this.loadBase();
    // Con los pagos únicos: de cada cuota y manejo solo resta lo que falta. Sin pagos es idéntico a lo de antes.
    const extraCommitments = cardCommitmentsWithPayments(cards, purchases, cardPayments, from, to);
    const projection = this.engine.project({ snapshot, scheduledExpenses: scheduled, scheduledIncomes: incomes, extraCommitments, from: startOfDayUTC(from), to });
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    const cardNames = new Map(cards.map((c) => [c.id, c.name]));
    return {
      from: isoDay(projection.from),
      to: isoDay(projection.to),
      netWorth: projection.netWorth.toJSON(),
      committed: projection.committed.toJSON(),
      availableBalance: projection.availableBalance.toJSON(),
      isShortfall: projection.isShortfall,
      commitments: projection.commitments.map((c) => commitmentView(c, cardNames)),
      accounts: projection.accounts.map((a) => ({
        accountId: a.accountId,
        name: names.get(a.accountId) ?? '',
        balance: a.balance.toJSON(),
        committed: a.committed.toJSON(),
        available: a.available.toJSON(),
      })),
      timeline: projection.timeline.map((p) => ({ date: isoDay(p.date), balance: p.balance.toJSON() })),
      expectedIncome: projection.expectedIncome.toJSON(),
      availableWithIncome: projection.availableWithIncome.toJSON(),
      lowestWithIncome: { date: isoDay(projection.lowestWithIncome.date), balance: projection.lowestWithIncome.balance.toJSON() },
      ...(projection.lastExpectedIncomeDate && { lastExpectedIncomeDate: isoDay(projection.lastExpectedIncomeDate) }),
    };
  }
}
