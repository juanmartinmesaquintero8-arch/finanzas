/** Contrato de la API (ver apps/api/src/application/views.ts). Sin lógica de negocio. */
export interface MoneyView {
  amount: string;
  currency: string;
}

export type AccountType = 'CASH' | 'BANK' | 'DIGITAL' | 'SAVINGS' | 'CREDIT';
export type TransactionType = 'INCOME' | 'EXPENSE' | 'TRANSFER';
export type Frequency = 'ONCE' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  initialBalance: MoneyView;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  amount: MoneyView;
  date: string;
  description: string;
  category: string | null;
  accountId: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  /** Solo en la app móvil: el movimiento es un pago de tarjeta y no se edita como los demás. */
  cardPayment?: CardPaymentInfo;
}

export interface CardPaymentInfo {
  /** Por qué no se puede editar o borrar desde el historial. */
  message: string;
  /** true solo si su compra o tarjeta ya no existe: no queda deuda que cuadrar. */
  canDelete: boolean;
}

export interface TransactionPage {
  items: Transaction[];
  nextCursor: string | null;
}

export interface ScheduledExpense {
  id: string;
  description: string;
  amount: MoneyView;
  accountId: string;
  frequency: Frequency;
  startDate: string;
  endDate: string | null;
  settledThrough: string | null;
  /** Solo la app móvil la usa; la API aún no la envía. */
  category?: string | null;
}

/** Un ingreso programado se ve igual que un gasto programado. */
export type ScheduledIncome = ScheduledExpense;

export interface Summary {
  netWorth: MoneyView;
  accounts: { accountId: string; name: string; type: AccountType; balance: MoneyView }[];
}

/** De qué tarjeta es un compromiso. Solo la app móvil lo envía; la web y la API no tienen tarjetas. */
export interface CommitmentCard {
  cardId: string;
  cardName: string;
  part: 'INSTALLMENT' | 'COMMISSION' | 'FEE';
  /** La cuota aún lleva interés por pagar. */
  hasInterest: boolean;
  /** Estaba vencido y se muestra en el inicio del periodo. */
  overdue: boolean;
}

export interface CommitmentView {
  scheduledExpenseId: string;
  description: string;
  accountId: string;
  date: string;
  amount: MoneyView;
  card?: CommitmentCard;
}

export interface Projection {
  from: string;
  to: string;
  netWorth: MoneyView;
  committed: MoneyView;
  availableBalance: MoneyView;
  isShortfall: boolean;
  commitments: CommitmentView[];
  accounts: { accountId: string; name: string; balance: MoneyView; committed: MoneyView; available: MoneyView }[];
  timeline: { date: string; balance: MoneyView }[];
  /** Solo la app móvil los calcula (ingresos programados); la API no los envía. */
  expectedIncome?: MoneyView;
  availableWithIncome?: MoneyView;
  lowestWithIncome?: { date: string; balance: MoneyView };
  /** Fecha ('YYYY-MM-DD') del último ingreso esperado en la ventana; ausente si no hay. */
  lastExpectedIncomeDate?: string;
}

/** Proyección con los datos de ingresos esperados ya presentes. */
export type ProjectionWithIncome = Projection &
  Required<Pick<Projection, 'expectedIncome' | 'availableWithIncome' | 'lowestWithIncome'>>;

export interface CreateAccountInput {
  name: string;
  type: AccountType;
  initialBalance: string;
}

/** PATCH /accounts/:id: la web siempre envía los tres campos. */
export type UpdateAccountInput = CreateAccountInput;

export interface CreateTransactionInput {
  type: TransactionType;
  amount: string;
  date: string;
  description: string;
  category?: string;
  accountId?: string;
  fromAccountId?: string;
  toAccountId?: string;
}

export interface CreateScheduledExpenseInput {
  description: string;
  amount: string;
  accountId: string;
  frequency: Frequency;
  startDate: string;
  endDate?: string;
  category?: string;
}

export type CreateScheduledIncomeInput = CreateScheduledExpenseInput;

/** Una fila de "En qué gasto": montos como texto de entero (bigint), porcentajes solo para mostrar. */
export interface SpendingRowView {
  key: string;
  label: string;
  kind: 'category' | 'uncategorized' | 'other';
  amount: string;
  percent: number;
  /** Largo de la barra, 0 a 100, relativo a la mayor fila. */
  barPct: number;
  /** Posición de la marca del mes anterior sobre la misma escala; null si no hay. */
  previousMarkPct: number | null;
  /** Gasto de esta fila menos el del mes de comparación (puede ser negativo); null sin comparación. */
  delta: string | null;
  isNew: boolean;
}

export interface SpendingView {
  /** 'YYYY-MM' */
  month: string;
  previousMonth: string;
  isCurrent: boolean;
  /** En el mes en curso: hasta qué día del mes se comparó; null en un mes cerrado. */
  comparedUntilDay: number | null;
  /** Primer y último mes a los que se puede navegar. */
  oldestMonth: string;
  currentMonth: string;
  total: string;
  /** Total del mes de comparación; null si ese mes no tuvo gastos. */
  previousTotal: string | null;
  /** total - previousTotal (puede ser negativo); null si el mes anterior no tuvo gastos. */
  totalDelta: string | null;
  rows: SpendingRowView[];
}

export type CardFeeKind = 'NONE' | 'FIXED_MONTHLY' | 'ON_MOVEMENT';
export type RateBasis = 'MV' | 'EA';

/** Una cuota: montos como texto de entero (bigint). */
export interface InstallmentView {
  number: number;
  /** 'YYYY-MM-DD' */
  dueDate: string;
  capital: string;
  interest: string;
  total: string;
}

/** La cuota que sigue en una compra: solo su capital, como en el extracto. El interés va aparte. */
export type NextInstallmentView = Pick<InstallmentView, 'number' | 'dueDate' | 'capital'>;

export interface PurchaseView {
  id: string;
  cardId: string;
  description: string;
  category: string | null;
  amount: string;
  installments: number;
  paidInstallments: number;
  purchaseDate: string;
  firstDueDate: string;
  monthlyRatePpm: number;
  closedOn: string | null;
  dueDayAnchor: number | null;
  /** Comisión pactada; '0' si no tiene. */
  commission: string;
  /** Lo que falta de la comisión. */
  commissionOwed: string;
  /** Interés ya fijado que falta por pagar: en la tarjeta se ve en el extracto, no en cada cuota. */
  interestOwed: string;
  /** La parte de `interestOwed` que ya venció. */
  interestOverdue: string;
  /** La primera cuota con capital por pagar, con solo el capital que le falta; null si ya no se debe capital o está liquidada. */
  next: NextInstallmentView | null;
  /** Cuotas con su capital ya pagado (las anteriores a `next`) y cuotas que tiene hoy (un pago de la versión anterior pudo reducirlas). */
  paidCount: number;
  installmentCount: number;
  /** Ya recibió algún pago, está liquidada o cuadrada con el extracto: solo se pueden cambiar la descripción y la categoría. */
  locked: boolean;
  /** Día en que se cuadró con el extracto ('YYYY-MM-DD'); null si sus cuotas salen del monto original. */
  adjustedOn: string | null;
  /** Por qué no se puede volver a cuadrar ni quitar el ajuste (pagos posteriores que tocaron la compra); null si se puede. */
  adjustmentLock: string | null;
}

export interface PendingFeeView {
  /** 'YYYY-MM' */
  month: string;
  dueDate: string;
  amount: string;
}

/** Resumen de la tarjeta para su próxima fecha de pago, como el extracto del banco. */
export interface CardStatementView {
  dueDate: string;
  /** Periodo del extracto; null si la tarjeta no tiene día de corte. `closed`: su corte ya pasó y sus cuotas ya cuentan. */
  period: { from: string; to: string; closed: boolean } | null;
  installments: string;
  interest: string;
  fees: string;
  commissions: string;
  /** Capital de esas cuotas que ya se pagó por adelantado: resta. */
  advance: string;
  /** installments + interest + fees + commissions − advance. */
  minimumPayment: string;
  /** Lo más que se puede pagar hoy. */
  totalPayment: string;
}

export interface CardView {
  id: string;
  name: string;
  dueDay: number;
  /** Día en que el banco cierra el extracto; null si aún no se ha dicho. */
  cutDay: number | null;
  /** Días de corte anteriores, si cambió con pagos: el de cada tramo rigió hasta `until` ('YYYY-MM-DD'). */
  cutHistory?: { until: string; cutDay: number }[];
  paymentAccountId: string;
  feeKind: CardFeeKind;
  feeAmount: string | null;
  rateBasis: RateBasis | null;
  /** La tasa como se escribe: '1,87'. */
  rateText: string | null;
  /** Tasa mensual en ppm con la que se calculan las compras nuevas (0 sin intereses). */
  monthlyRatePpm: number;
  chargesInterest: boolean;
  /** Capital pendiente de todas sus compras. */
  debt: string;
  purchases: PurchaseView[];
  pendingFees: PendingFeeView[];
  /** Último mes de manejo con pago real ('YYYY-MM'); null si no hay ninguno. */
  lastPaidFeeMonth: string | null;
  /** Lo vencido hoy (cuotas y manejo sin pagar con fecha anterior a hoy). */
  overdue: string;
  /** Último pago único a la tarjeta; null si aún no tiene ninguno (siguen los botones del sistema anterior). */
  lastCardPayment: { id: string; total: string; paidOn: string } | null;
  /** Hoy hay algo que se pueda pagar (el máximo del día es mayor que 0). Un manejo futuro se lista, pero no cuenta. */
  payable: boolean;
  /** Extracto de la próxima fecha de pago; null cuando no hay nada que pagar (`payable` es false). */
  statement: CardStatementView | null;
  /** Próxima fecha de pago desde hoy ('YYYY-MM-DD'): la fecha límite del extracto con que se cuadra una compra. */
  nextDueDate: string;
}

/** Lo que se copia del extracto para cuadrar una compra. Montos en pesos enteros, como texto. */
export interface AdjustmentInput {
  /** Capital que cobra este extracto. */
  capital: string;
  /** Intereses que cobra este extracto. */
  interest: string;
  /** Saldo que queda después. */
  balance: string;
  /** Cuotas que faltan: de 1 a 72 si hay saldo; 0 si no. */
  remaining: number;
  /** Fecha de la siguiente cuota ('YYYY-MM-DD'), después de la fecha límite. */
  nextDueDate: string;
}

/** Lo que una compra suma hoy al pago mínimo y a la deuda (capital pendiente). */
export interface AdjustmentFigures {
  minimum: string;
  debt: string;
}

/** Antes y después de cuadrar una compra, para confirmar. */
export interface AdjustmentPreview {
  /** Fecha límite del extracto ('YYYY-MM-DD'). */
  dueDate: string;
  before: AdjustmentFigures;
  after: AdjustmentFigures;
}

export type AdjustmentPreviewResult = { ok: true; preview: AdjustmentPreview } | { ok: false; error: string };

/** Qué cuotas de manejo sin pagar desaparecen o cambian si se hace un cambio. */
export interface FeeImpact {
  lostCount: number;
  lostAmount: string;
  changedCount: number;
  /** Cuotas que cambian de fecha sin cambiar de valor (solo al cambiar el corte). */
  movedCount?: number;
  /** Cuotas que antes no se veían y aparecerían (solo al cambiar el corte). */
  newCount?: number;
  newAmount?: string;
}

export interface CardInput {
  name: string;
  dueDay: number;
  cutDay?: number;
  paymentAccountId: string;
  feeKind: CardFeeKind;
  feeAmount?: string;
  /** Ambos o ninguno: sin ellos la tarjeta no cobra intereses. */
  rateBasis?: RateBasis;
  rateText?: string;
}

export interface PurchaseInput {
  cardId: string;
  description: string;
  amount: string;
  installments: number;
  purchaseDate: string;
  firstDueDate: string;
  category?: string;
  paidInstallments?: number;
  withoutInterest?: boolean;
  /** Comisión en pesos enteros. Al crear, ausente vale 0; al editar, ausente conserva la actual y '0' la quita. */
  commission?: string;
}

export interface PayInstallmentInput {
  fromAccountId: string;
  paidOn: string;
  /** Interés de esta cuota si el extracto dice otro valor (≥ 0, sin decimales). */
  interest?: string;
  /** Número de la cuota que se ve en pantalla: evita que un segundo toque pague la siguiente. */
  installment?: number;
}

export interface SettleInput {
  fromAccountId: string;
  paidOn: string;
}

export interface PayFeeInput {
  fromAccountId: string;
  paidOn: string;
  amount?: string;
}

/** Datos de un pago único a la tarjeta, para el desglose. Montos en pesos enteros como texto. */
export interface CardPaymentPreviewInput {
  amount: string;
  paidOn: string;
  fromAccountId: string;
}

/** Pago único a la tarjeta. `paymentId` se crea al abrir el formulario: repetirlo no registra el pago dos veces. */
export interface CardPaymentInput extends CardPaymentPreviewInput {
  paymentId: string;
  /** Firma del desglose que se mostró: si el reparto ya no es el mismo, no se guarda nada. */
  expected?: string;
}

/** Desglose de un pago único antes de confirmarlo. */
export interface CardPaymentPreview {
  total: string;
  /** Lo más que se puede pagar ese día. */
  max: string;
  fees: { month: string; amount: string }[];
  /**
   * Por compra. `paidOff`: queda pagada por completo, y entonces `capital` es todo el que se le paga. Si sigue debiendo,
   * `capital` es solo el que se debía, `advanceCapital` el que va al pago siguiente (en las fechas `advanceDueDates`,
   * en orden) y `extra` el que baja sus cuotas siguientes, que quedan en `lowered.count` de `lowered.amount` (la mayor;
   * las demás llevan lo mismo o un peso menos). fees + Σ (commission + interest + capital + advanceCapital + extra) = total.
   */
  purchases: {
    purchaseId: string;
    description: string;
    commission: string;
    interest: string;
    capital: string;
    advanceCapital: string;
    advanceDueDates: string[];
    extra: string;
    lowered: { count: number; amount: string } | null;
    paidOff: boolean;
  }[];
  /** Lo vencido que queda sin pagar después de este pago. */
  pending: string;
  /** Lo del periodo que este pago no cubre y su fecha; null si cubre todo lo del periodo. */
  dueSoon: { amount: string; dueDate: string } | null;
  /** Firma del reparto, para confirmar exactamente este desglose. */
  signature: string;
}

/**
 * Pago mínimo (`thisMonth`: lo vencido y lo del periodo) y pago total (`max`) al día del pago.
 * `retry`: falló la lectura, no los datos del pago, así que sirve pedirlos de nuevo.
 */
export type CardPaymentShortcuts = { ok: true; thisMonth: string; max: string } | { ok: false; error: string; retry?: boolean };

export type CardPaymentPreviewResult = { ok: true; preview: CardPaymentPreview } | { ok: false; error: string };

/** Lo que se confirma antes de guardar una compra. */
export interface PurchasePreview {
  totalCount: number;
  /** Cuotas que faltan por pagar (todas, si no hay cuotas ya pagadas). */
  remainingCount: number;
  /** Solo las cuotas que faltan. */
  installments: InstallmentView[];
  totalInterest: string;
  /** Comisión por pagar; '0' si no tiene o si ya hay cuotas pagadas. */
  commission: string;
  /** Comisión que se da por pagada porque la compra se registra con cuotas ya pagadas; '0' si no. No entra en el total. */
  settledCommission: string;
  /** Capital que falta + `totalInterest` + `commission`. */
  totalToPay: string;
}

export type PurchasePreviewResult = { ok: true; preview: PurchasePreview } | { ok: false; error: string };

/** Revisión de la tasa escrita: error que bloquea, o advertencia que no bloquea. */
export interface RateCheck {
  error?: string;
  warning?: boolean;
}
