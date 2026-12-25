import type { FinanzasDb } from '@/data/database';
import { IdbAccountRepository } from '@/data/idb-account.repository';
import { IdbCardPaymentRepository, IdbCardPurchaseRepository, IdbCreditCardRepository } from '@/data/idb-card.repository';
import { IdbLedgerStore } from '@/data/idb-ledger-store';
import { IdbScheduledExpenseRepository } from '@/data/idb-scheduled-expense.repository';
import { IdbScheduledIncomeRepository } from '@/data/idb-scheduled-income.repository';
import { IdbTransactionRepository } from '@/data/idb-transaction.repository';
import { AccountService } from './account-service';
import { BackupService } from './backup-service';
import { CardMonthsService } from './card-months-service';
import { CardService } from './card-service';
import { ChangeBus } from './change-bus';
import { DataService } from './data-service';
import { buildPaymentReminder, type ReminderCard, type TextFile } from './payment-reminder';
import { ScheduledIncomeService } from './scheduled-income-service';
import { ScheduledService } from './scheduled-service';
import { SpendingService } from './spending-service';
import { SummaryService } from './summary-service';
import type { ServiceContext } from './support';
import { TransactionService } from './transaction-service';
import { todayISO } from '@finanzas/ui';
import { CUT_CHANGE_WITH_PAYMENTS } from './cut-change-switch';

export interface CreateServicesOptions {
  db: FinanzasDb;
  now?: () => Date;
  newId?: () => string;
  /** Solo para pruebas: si se puede cambiar el corte de una tarjeta con pagos. Por defecto, el interruptor. */
  cutChangeWithPayments?: boolean;
}

export interface AppServices {
  accounts: AccountService;
  transactions: TransactionService;
  scheduled: ScheduledService;
  scheduledIncomes: ScheduledIncomeService;
  cards: CardService;
  /** «Próximos meses» de las tarjetas. */
  cardMonths: CardMonthsService;
  summary: SummaryService;
  spending: SpendingService;
  backup: BackupService;
  data: DataService;
  bus: ChangeBus;
  /** Día de hoy (YYYY-MM-DD, hora de Colombia) según el reloj de la app. */
  today: () => string;
  /** Archivo de calendario con los recordatorios mensuales del pago de una tarjeta. No lee ni guarda nada. */
  paymentReminder: (card: ReminderCard) => TextFile;
}

/** Raíz de composición: conecta los adaptadores IndexedDB con los casos de uso. */
export function createServices({ db, now = () => new Date(), newId = () => crypto.randomUUID(), cutChangeWithPayments = CUT_CHANGE_WITH_PAYMENTS }: CreateServicesOptions): AppServices {
  const bus = new ChangeBus();
  const ctx: ServiceContext = {
    accounts: new IdbAccountRepository(db),
    transactions: new IdbTransactionRepository(db),
    scheduled: new IdbScheduledExpenseRepository(db),
    scheduledIncomes: new IdbScheduledIncomeRepository(db),
    cards: new IdbCreditCardRepository(db),
    purchases: new IdbCardPurchaseRepository(db),
    cardPayments: new IdbCardPaymentRepository(db),
    ledger: new IdbLedgerStore(db),
    bus,
    now,
    newId,
  };
  return {
    accounts: new AccountService(ctx),
    transactions: new TransactionService(ctx),
    scheduled: new ScheduledService(ctx),
    scheduledIncomes: new ScheduledIncomeService(ctx),
    cards: new CardService(ctx, { cutChangeWithPayments }),
    cardMonths: new CardMonthsService(ctx),
    summary: new SummaryService(ctx),
    spending: new SpendingService(ctx),
    backup: new BackupService(ctx),
    data: new DataService(ctx),
    bus,
    today: () => todayISO(now()),
    paymentReminder: (card) => buildPaymentReminder(card, now()),
  };
}
