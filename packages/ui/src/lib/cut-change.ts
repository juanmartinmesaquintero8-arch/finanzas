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
