import { formatDueDate, formatMoneyCompact, formatMonthLong, formatShortDate } from './format';
import type { CardInput, FeeImpact } from './types';

/** Un extracto: su periodo, su fecha límite y el pago mínimo si no se paga nada más. Fechas 'YYYY-MM-DD'. */
export interface CutStatementView {
  from: string;
  to: string;
  dueDate: string;
  minimumPayment: string;
}

/** Cuota de manejo que cambia de fecha: el mes que cobra ('YYYY-MM') y su vencimiento antes y después. */
export interface MovedFeeView {
  month: string;
  from: string;
  to: string;
}

/** Lo que cambia al cambiar el día de corte de una tarjeta con pagos, para confirmarlo antes de guardar. */
export interface CutChangePreview {
  /** El próximo extracto con el corte de hoy y con el nuevo. */
  before: CutStatementView;
  after: CutStatementView;
  /** after.minimumPayment − before.minimumPayment; '0' si no cambia. */
  minimumChange: string;
  /** Cuotas de manejo sin pagar que cambian de fecha. */
  movedFees: MovedFeeView[];
  /** Cuotas de manejo que se pierden, cambian o aparecen. */
  feeImpact: FeeImpact;
}

/** `preview` es null si no hay nada que confirmar aquí (el corte no cambia o la tarjeta no tiene pagos). */
export type CutChangePreviewResult = { ok: true; preview: CutChangePreview | null } | { ok: false; error: string };

export interface CutChangeApi {
  cutChangePreview(cardId: string, input: CardInput): Promise<CutChangePreviewResult>;
}

/** «2 dic – 28 dic»: el periodo de un extracto. Si cruza de año, los dos extremos llevan su año (como en el extracto). */
export function periodText(s: Pick<CutStatementView, 'from' | 'to'>, today: string): string {
  const format = s.from.slice(0, 4) === s.to.slice(0, 4) ? (day: string) => formatDueDate(day, today) : formatShortDate;
  return `${format(s.from)} – ${format(s.to)}`;
}

/** Cómo cambia el pago mínimo del próximo extracto, en una frase. */
export function minimumChangeText(preview: Pick<CutChangePreview, 'minimumChange'>): string {
  const change = BigInt(preview.minimumChange);
  if (change === 0n) return 'El pago mínimo no cambia.';
  const by = formatMoneyCompact((change < 0n ? -change : change).toString());
  return change > 0n ? `El pago mínimo sube ${by}.` : `El pago mínimo baja ${by}.`;
}

/** «Manejo de enero 2027: pasa del 15 ene 2027 al 15 feb 2027.» */
export function movedFeeText(fee: MovedFeeView, today: string): string {
  return `Manejo de ${formatMonthLong(fee.month)}: pasa del ${formatDueDate(fee.from, today)} al ${formatDueDate(fee.to, today)}.`;
}
