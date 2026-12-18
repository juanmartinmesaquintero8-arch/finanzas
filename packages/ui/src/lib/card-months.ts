import { addMonthsISO, formatDueDate, formatMoneyCompact, monthName } from './format';

/* «Próximos meses»: lo que se calcula pagar de tarjeta cada mes. Llega calculado; aquí solo se le pone texto. */

/** Una línea de un pago. Montos en pesos enteros como texto; fechas 'YYYY-MM-DD'. */
export interface CardMonthLineView {
  kind: 'CAPITAL' | 'COMMISSION' | 'INTEREST' | 'FEE';
  amount: string;
  overdue: boolean;
  /** Vencimiento propio; null en los intereses, que juntan los de varias cuotas. */
  dueDate: string | null;
  /** La compra; null en intereses y manejo. */
  description: string | null;
  installment: { number: number; count: number } | null;
  /** Mes que cobra el manejo ('YYYY-MM'). */
  feeMonth: string | null;
}

/** Lo que se paga en una fecha de pago de una tarjeta; `lines` suma exactamente `total`. */
export interface CardMonthPaymentView {
  cardId: string;
  dueDate: string;
  total: string;
  overdue: string;
  /** Lo que el «Pago mínimo» de hoy aún no trae de este valor; '0' si ya lo trae todo o es otro mes. */
  notInMinimum: string;
  lines: CardMonthLineView[];
}

export interface CardMonthView {
  /** 'YYYY-MM' */
  month: string;
  total: string;
  /** La parte de `total` que ya venció. */
  overdue: string;
  /** Alto de la barra, 0 a 100, respecto del mes más alto. */
  barPct: number;
  /** Una por tarjeta con algo que pagar ese mes; vacío en un mes sin pagos. */
  payments: CardMonthPaymentView[];
}

export interface CardMonthsView {
  /** Todas las tarjetas que se pudieron calcular, sumadas. */
  all: CardMonthView[];
  byCard: ReadonlyMap<string, CardMonthView[]>;
  /** Tarjetas (id) que no se pudieron calcular: callar parecería «no debes nada». */
  unchecked: string[];
}

/** De hoy a 11 meses el nombre del mes no se repite; más allá hace falta el año. */
const isNear = (date: string, today: string): boolean => date.slice(0, 7) < addMonthsISO(today, 12).slice(0, 7);

/** «Enero», o «Enero de 2028» si ese nombre ya se repite. */
export function monthName12(month: string, today: string): string {
  const name = monthName(month);
  const title = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return isNear(month, today) ? title : `${title} de ${month.slice(0, 4)}`;
}

/** «18 ene» si es de los próximos 12 meses; una fecha pasada o más lejana lleva el año si no es el de hoy. */
export function paymentDay(date: string, today: string): string {
  return formatDueDate(date, date >= today && isNear(date, today) ? date : today);
}

/** Lo que dice una barra a quien no la ve. */
export function monthBarLabel({ month, total, overdue }: Pick<CardMonthView, 'month' | 'total' | 'overdue'>, today: string): string {
  const name = monthName12(month, today);
  if (BigInt(total) === 0n) return `${name}, sin pagos`;
  const late = BigInt(overdue) > 0n ? `, incluye ${formatMoneyCompact(overdue)} vencidos` : '';
  return `${name}, más o menos ${formatMoneyCompact(total)}${late}`;
}

/** Qué es una línea y su detalle: la cuota, el mes del manejo y, si no es la del pago (`paymentDate`), su fecha. */
export function lineText(line: CardMonthLineView, paymentDate: string, today: string): { label: string; detail: string | null } {
  if (line.kind === 'INTEREST') return { label: line.overdue ? 'Intereses vencidos' : 'Intereses (estimado)', detail: null };
  const parts: string[] = [];
  if (line.installment) parts.push(`cuota ${line.installment.number} de ${line.installment.count}`);
  if (line.kind === 'COMMISSION') parts.push('comisión');
  if (line.feeMonth) parts.push(monthName(line.feeMonth));
  if (line.dueDate && line.overdue) parts.push(`venció el ${paymentDay(line.dueDate, today)}`);
  else if (line.dueDate && line.dueDate !== paymentDate) parts.push(`vence el ${paymentDay(line.dueDate, today)}`);
  return { label: line.kind === 'FEE' ? 'Cuota de manejo' : (line.description ?? ''), detail: parts.join(', ') || null };
}
