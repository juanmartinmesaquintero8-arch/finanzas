import type { ActionResult } from './action-result';
import { addMonthsISO, formatDueDate, formatMoneyCompact, parseAmountInput } from './format';
import type {
  AdjustmentInput,
  AdjustmentPreviewResult,
  CardFeeKind,
  CardInput,
  CardPaymentInput,
  CardPaymentPreview,
  CardPaymentPreviewInput,
  CardPaymentPreviewResult,
  CardPaymentShortcuts,
  CardStatementView,
  CardView,
  FeeImpact,
  InstallmentView,
  PurchaseInput,
  PurchasePreview,
  PurchasePreviewResult,
  PurchaseView,
  RateBasis,
  RateCheck,
} from './types';
import type { FieldErrors, ValidationResult } from './validation';

/** Lo que la pantalla de tarjetas necesita de la app: sus acciones y sus cálculos. */
export interface CardsApi {
  createCard(input: CardInput): Promise<ActionResult>;
  updateCard(id: string, input: CardInput): Promise<ActionResult>;
  removeCard(id: string): Promise<ActionResult>;
  addPurchase(input: PurchaseInput): Promise<ActionResult>;
  updatePurchase(id: string, input: PurchaseInput): Promise<ActionResult>;
  removePurchase(id: string): Promise<ActionResult>;
  undoLastPayment(id: string, input?: { installment?: number }): Promise<ActionResult>;
  undoLastFee(cardId: string, input?: { month?: string }): Promise<ActionResult>;
  /** Pago único: atajos al día del pago, desglose sin escribir nada, registro y deshacer. */
  paymentShortcuts(cardId: string, paidOn: string): Promise<CardPaymentShortcuts>;
  previewCardPayment(cardId: string, input: CardPaymentPreviewInput): Promise<CardPaymentPreviewResult>;
  payCard(cardId: string, input: CardPaymentInput): Promise<ActionResult>;
  undoLastCardPayment(cardId: string, input?: { paymentId?: string }): Promise<ActionResult>;
  cardChangeImpact(cardId: string, input: CardInput): Promise<FeeImpact>;
  purchaseRemovalImpact(purchaseId: string): Promise<FeeImpact>;
  purchaseChangeImpact(purchaseId: string, input: PurchaseInput): Promise<FeeImpact>;
  /** Cuadrar una compra con el extracto: antes y después sin escribir nada, guardar y quitar el ajuste. */
  previewAdjustment(purchaseId: string, input: AdjustmentInput): Promise<AdjustmentPreviewResult>;
  adjustPurchase(purchaseId: string, input: AdjustmentInput): Promise<ActionResult>;
  removeAdjustment(purchaseId: string): Promise<ActionResult>;
  /** Fecha límite del extracto que se cuadra hoy ('YYYY-MM-DD'), con el mismo «hoy» con que se guarda el ajuste. */
  statementDueDate(dueDay: number): string;
  checkRate(text: string, basis: RateBasis): RateCheck;
  suggestFirstDueDate(card: Pick<CardView, 'dueDay' | 'cutDay'>, purchaseDate: string): string | null;
  /** Con `agreed`, calcula con lo que ya se pactó en esa compra y no con la tasa actual de la tarjeta. */
  previewPurchase(
    card: Pick<CardView, 'id' | 'dueDay' | 'cutDay' | 'monthlyRatePpm'>,
    input: PurchaseInput,
    agreed?: Pick<PurchaseView, 'monthlyRatePpm' | 'purchaseDate' | 'firstDueDate' | 'dueDayAnchor'>,
  ): PurchasePreviewResult;
}

/** Lo que dice el servicio si el reparto cambió entre el desglose y la confirmación. */
export const CARD_CHANGED = 'La tarjeta cambió mientras registrabas el pago. Revisa el desglose e inténtalo de nuevo.';

const MAX_INSTALLMENTS = 72;
const RATE_ZERO = 'La tasa debe ser mayor que 0. Si no cobra intereses, elige "Sin intereses".';
const WHOLE = /^\d+$/;

function wholeIn(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!WHOLE.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= min && n <= max ? n : null;
}

export interface CardFormValues {
  name: string;
  dueDayText: string;
  cutDayText: string;
  /** En una tarjeta nueva el corte es obligatorio; al editar una vieja puede quedar vacío. */
  cutRequired: boolean;
  paymentAccountId: string;
  feeKind: CardFeeKind;
  feeAmountText: string;
  hasInterest: boolean;
  rateBasis: RateBasis;
  rateText: string;
}

export function validateCardForm(v: CardFormValues, checkRate: CardsApi['checkRate']): ValidationResult<CardInput> {
  const errors: FieldErrors = {};
  if (!v.name.trim()) errors.name = 'Escribe el nombre de la tarjeta.';
  const dueDay = wholeIn(v.dueDayText, 1, 31);
  if (dueDay === null) errors.dueDay = 'El día de pago va de 1 a 31.';
  const cutText = v.cutDayText.trim();
  const cutDay = wholeIn(cutText, 1, 31);
  if (cutText === '') {
    if (v.cutRequired) errors.cutDay = 'Escribe el día de corte.';
  } else if (cutDay === null) errors.cutDay = 'El día de corte va de 1 a 31.';
  else if (cutDay === dueDay) errors.cutDay = 'El día de corte no puede ser el mismo día de pago.';
  if (!v.paymentAccountId) errors.account = 'Elige la cuenta desde la que pagas.';
  const charges = v.feeKind !== 'NONE';
  const feeAmount = charges ? parseAmountInput(v.feeAmountText) : null;
  if (charges && !feeAmount) errors.feeAmount = 'Escribe cuánto cobra de manejo.';
  if (v.hasInterest) {
    if (/^[0.,\s]*$/.test(v.rateText)) errors.rate = RATE_ZERO;
    else {
      const { error } = checkRate(v.rateText, v.rateBasis);
      if (error) errors.rate = error;
    }
  }
  if (Object.keys(errors).length > 0 || dueDay === null) return { ok: false, errors };
  const value: CardInput = { name: v.name.trim(), dueDay, paymentAccountId: v.paymentAccountId, feeKind: v.feeKind };
  if (cutDay !== null) value.cutDay = cutDay;
  if (feeAmount) value.feeAmount = feeAmount;
  if (v.hasInterest) {
    value.rateBasis = v.rateBasis;
    value.rateText = v.rateText.trim();
  }
  return { ok: true, value };
}

export interface PurchaseFormValues {
  cardId: string;
  description: string;
  amountText: string;
  /** Un número de las opciones, o 'Otro'. */
  installmentsChoice: string;
  otherInstallmentsText: string;
  purchaseDate: string;
  firstDueDate: string;
  category: string;
  paidText: string;
  withoutInterest: boolean;
  isAdvance: boolean;
  /** Solo cuenta si es un avance. */
  commissionText: string;
}

export function installmentsOf(choice: string, otherText: string): number | null {
  return choice === 'Otro' ? wholeIn(otherText, 1, MAX_INSTALLMENTS) : wholeIn(choice, 1, MAX_INSTALLMENTS);
}

/** Pesos enteros escritos en un campo donde 0 es válido (p. ej. la comisión: «sin comisión»); null si está vacío. */
function commissionOf(text: string): string | null {
  return /\d/.test(text) ? (parseAmountInput(text) ?? '0') : null;
}

export function validatePurchaseForm(v: PurchaseFormValues): ValidationResult<PurchaseInput> {
  const errors: FieldErrors = {};
  if (!v.cardId) errors.card = 'Elige la tarjeta.';
  if (!v.description.trim()) errors.description = 'Escribe qué compraste.';
  const amount = parseAmountInput(v.amountText);
  if (!amount) errors.amount = 'Escribe un monto mayor a cero.';
  const installments = installmentsOf(v.installmentsChoice, v.otherInstallmentsText);
  if (installments === null) errors.installments = 'El número de cuotas va de 1 a 72.';
  if (!v.purchaseDate) errors.purchaseDate = 'Elige la fecha de la compra.';
  if (!v.firstDueDate) errors.firstDueDate = 'Elige la fecha de la primera cuota.';
  else if (v.purchaseDate && v.firstDueDate < v.purchaseDate) errors.firstDueDate = 'La primera cuota no puede ser antes de la compra.';
  const paid = v.paidText.trim() === '' ? 0 : wholeIn(v.paidText, 0, MAX_INSTALLMENTS);
  if (paid === null || (installments !== null && paid > installments)) errors.paid = 'Las cuotas ya pagadas no pueden ser más que el total de cuotas.';
  const commission = v.isAdvance ? commissionOf(v.commissionText) : undefined;
  if (commission === null) errors.commission = 'Escribe la comisión del avance.';
  else if (commission && amount && BigInt(commission) > BigInt(amount)) errors.commission = 'La comisión no puede ser mayor que el monto.';
  if (Object.keys(errors).length > 0 || !amount || installments === null) return { ok: false, errors };
  const value: PurchaseInput = { cardId: v.cardId, description: v.description.trim(), amount, installments, purchaseDate: v.purchaseDate, firstDueDate: v.firstDueDate };
  const category = v.category.trim();
  if (category) value.category = category;
  if (paid) value.paidInstallments = paid;
  if (v.withoutInterest) value.withoutInterest = true;
  if (commission) value.commission = commission;
  return { ok: true, value };
}

/** Lo que se escribe para cuadrar una compra con el extracto. `dueDate` es la fecha límite que se muestra. */
export interface AdjustmentFormValues {
  capitalText: string;
  interestText: string;
  balanceText: string;
  remainingText: string;
  nextDueDate: string;
  dueDate: string;
}

export function validateAdjustmentForm(v: AdjustmentFormValues): ValidationResult<AdjustmentInput> {
  const errors: FieldErrors = {};
  // Aquí el 0 es una respuesta válida: «el extracto no cobra capital» no es lo mismo que dejar el campo vacío.
  const capital = commissionOf(v.capitalText);
  if (capital === null) errors.capital = 'Escribe el capital que cobra el extracto (0 si no cobra).';
  const interest = commissionOf(v.interestText);
  if (interest === null) errors.interest = 'Escribe los intereses que cobra el extracto (0 si no cobra).';
  const balance = commissionOf(v.balanceText);
  if (balance === null) errors.balance = 'Escribe el saldo que queda (0 si no queda).';
  let remaining: number | null = null;
  if (balance === '0') {
    remaining = v.remainingText.trim() === '' ? 0 : wholeIn(v.remainingText, 0, 0);
    if (remaining === null) errors.remaining = 'Si no queda saldo, no quedan cuotas: escribe 0.';
  } else if (balance !== null) {
    remaining = wholeIn(v.remainingText, 1, MAX_INSTALLMENTS);
    if (remaining === null) errors.remaining = 'Las cuotas que faltan van de 1 a 72.';
  }
  if (!v.nextDueDate || v.nextDueDate <= v.dueDate) errors.nextDueDate = 'La siguiente cuota va después de la fecha límite.';
  if (Object.keys(errors).length > 0 || capital === null || interest === null || balance === null || remaining === null) return { ok: false, errors };
  return { ok: true, value: { capital, interest, balance, remaining, nextDueDate: v.nextDueDate } };
}

/** El aviso antes de confirmar un cambio que afecta cuotas de manejo sin pagar; null si no afecta ninguna. */
export function feeImpactText(impact: FeeImpact): string | null {
  const count = (n: number) => `${n} ${n === 1 ? 'cuota' : 'cuotas'} de manejo`;
  const parts: string[] = [];
  if (impact.lostCount > 0) parts.push(`Dejarás de ver ${count(impact.lostCount)} por ${formatMoneyCompact(impact.lostAmount)}.`);
  if (impact.changedCount > 0) parts.push(`Cambiará el valor de ${count(impact.changedCount)} sin pagar.`);
  const moved = impact.movedCount ?? 0;
  if (moved > 0) parts.push(`Cambiará la fecha de ${count(moved)} sin pagar.`);
  const added = impact.newCount ?? 0;
  if (added > 0) {
    const by = formatMoneyCompact(impact.newAmount ?? '0');
    parts.push(added === 1 ? `Aparecerá 1 cuota de manejo nueva por ${by}.` : `Aparecerán ${added} cuotas de manejo nuevas por ${by}.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/** Una línea del extracto; `negative` si resta. */
export interface StatementLine {
  label: string;
  amount: string;
  negative?: true;
}

/** Las líneas que forman el pago mínimo, en el orden del extracto y sin las que están en cero. */
export function statementLines(s: CardStatementView): StatementLine[] {
  const lines: StatementLine[] = [
    { label: 'Cuotas del mes', amount: s.installments },
    { label: 'Intereses', amount: s.interest },
    { label: 'Cuota de manejo', amount: s.fees },
    { label: 'Comisiones', amount: s.commissions },
    { label: 'Adelanto aplicado', amount: s.advance, negative: true },
  ];
  return lines.filter((l) => BigInt(l.amount) !== 0n);
}

const money = formatMoneyCompact;

/** Las cuotas de una compra nueva, solo su capital. La división exacta deja los pesos que sobran en la primera; las demás son iguales. */
function installmentsText({ totalCount: n, installments }: PurchasePreview, on: (i: InstallmentView) => string): string {
  const first = installments[0]!;
  const last = installments[n - 1]!;
  if (n === 1) return `Vas a pagar 1 cuota de ${money(first.capital)} el ${on(first)}.`;
  if (first.capital === last.capital) return `Vas a pagar ${n} cuotas de ${money(first.capital)}: la primera el ${on(first)} y la última el ${on(last)}.`;
  const rest = n === 2 ? `la última de ${money(last.capital)} el ${on(last)}` : `${n - 1} de ${money(last.capital)} hasta el ${on(last)}`;
  return `Vas a pagar ${n} cuotas: la primera de ${money(first.capital)} el ${on(first)} y ${rest}.`;
}

/**
 * El párrafo de la confirmación: cada cuota con solo su capital, y la comisión y los intereses aparte, de modo que
 * lo que se lee suma el total. Si ya hay cuotas pagadas habla solo de lo que falta.
 */
export function purchaseSummary(p: PurchasePreview, today: string): string {
  const settled = BigInt(p.settledCommission) > 0n ? ` La comisión de ${money(p.settledCommission)} se da por pagada.` : '';
  if (p.remainingCount === 0) return `Ya tienes pagadas las ${p.totalCount} cuotas. No queda nada por pagar.${settled}`;
  const on = (i: InstallmentView) => formatDueDate(i.dueDate, today);
  if (p.remainingCount < p.totalCount) {
    const at = (i: InstallmentView) => `${money(i.capital)} el ${on(i)}`;
    const first = p.installments[0]!;
    const last = p.installments[p.installments.length - 1]!;
    const interest = BigInt(p.totalInterest) > 0n ? `Intereses por pagar: ${money(p.totalInterest)}. ` : '';
    const totals = `${interest}Total por pagar: ${money(p.totalToPay)}.${settled}`;
    if (p.remainingCount === 1) return `Te falta 1 de ${p.totalCount} cuotas: ${at(first)}. ${totals}`;
    return `Te faltan ${p.remainingCount} de ${p.totalCount} cuotas. La próxima: ${at(first)}. La última: ${at(last)}. ${totals}`;
  }
  const single = p.totalCount === 1;
  const sentences = [installmentsText(p, on)];
  if (BigInt(p.commission) > 0n) sentences.push(`Comisión: ${money(p.commission)} con ${single ? 'esa' : 'la primera'} cuota.`);
  if (BigInt(p.totalInterest) > 0n) sentences.push(`Intereses estimados: ${money(p.totalInterest)}, se cobran aparte${single ? '' : ' cada mes'}.`);
  return [...sentences, `Total a pagar: ${money(p.totalToPay)}.`].join(' ');
}

/** Identificador de un pago único, creado al abrir el formulario: repetirlo no registra el pago dos veces. */
export function newPaymentId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 'A', 'A y B' o 'A, B y C'. */
function inWords(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

/** La fecha de un pago: «18 ene» si es el próximo 18 de enero; de ahí en adelante, o si ya pasó, con el año si no es el de hoy. */
function paymentDate(date: string, today: string): string {
  const isNext = date >= today && date < addMonthsISO(today, 12);
  return formatDueDate(date, isNext ? date : today);
}

/**
 * La línea de una compra en el desglose, solo con las partes que recibe: lo que se debía (capital, intereses,
 * comisión), lo que va al pago siguiente y lo que baja sus cuotas siguientes, con cuántas quedan y de cuánto.
 * Lo que se lee suma lo que recibe la compra. null si no recibe nada.
 */
export function purchaseSplit(p: CardPaymentPreview['purchases'][number], today: string): { label: string; text: string } | null {
  const parts = [
    { amount: p.capital, of: 'de capital' },
    { amount: p.interest, of: 'de intereses' },
    { amount: p.commission, of: 'de comisión' },
  ].filter((part) => BigInt(part.amount) > 0n);
  const sentences: string[] = [];
  if (parts.length > 0) sentences.push(inWords(parts.map((part) => `${money(part.amount)} ${part.of}`)));
  const first = p.advanceDueDates[0];
  if (BigInt(p.advanceCapital) > 0n && first !== undefined) {
    const where = p.advanceDueDates.length === 1 ? 'al pago del' : 'a los pagos desde el';
    sentences.push(`${money(p.advanceCapital)} ${where} ${paymentDate(first, today)}`);
  }
  if (BigInt(p.extra) > 0n && p.lowered) {
    const left = p.lowered.count === 1 ? 'queda 1' : `quedan ${p.lowered.count}`;
    sentences.push(`${money(p.extra)} bajan tus cuotas siguientes: ${left} de ${money(p.lowered.amount)}`);
  }
  if (sentences.length === 0) return null;
  if (p.paidOff) sentences.push(`${p.description} queda pagada`);
  // Una sola parte de lo que se debía se lee sin punto final, como siempre; lo demás son frases completas.
  const text = sentences.length === 1 && parts.length > 0 ? sentences[0] : `${sentences.join('. ')}.`;
  return { label: `${p.description}:`, text };
}

/** Por encima de este valor (en pesos, por cada mes que se cobra) la cuota de manejo parece ser el cupo de la tarjeta. */
export const HIGH_FEE_THRESHOLD = 100_000n;

/** Aviso no bloqueante: ¿el valor escrito parece demasiado alto para una cuota de manejo? */
export function feeLooksTooHigh(feeAmountText: string): boolean {
  const digits = parseAmountInput(feeAmountText);
  return digits !== null && BigInt(digits) > HIGH_FEE_THRESHOLD;
}
