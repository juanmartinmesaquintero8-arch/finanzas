import { Money } from '../money/money';
import { addDaysUTC, startOfDayUTC } from '../shared/date';
import { assertDomain } from '../shared/domain-validation.error';
import { CutChange, CutRule, cutSchedule } from './cut-schedule';
import { InterestRate } from './interest-rate';

export type CardFee =
  | { kind: 'NONE' }
  | { kind: 'FIXED_MONTHLY'; amount: Money }
  | { kind: 'ON_MOVEMENT'; amount: Money };

/** Mes calendario en formato `YYYY-MM`. */
export type YearMonth = string;

const YEAR_MONTH = /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/;
const CUT_RANGE = 'El día de corte va de 1 a 31.';
const CUT_ORDER = 'Los cambios del día de corte deben ir en orden de fecha.';

const isCutDay = (day: number): boolean => Number.isInteger(day) && day >= 1 && day <= 31;
const isDay = (date: Date): boolean => date instanceof Date && !Number.isNaN(date.getTime()) && startOfDayUTC(date).getTime() === date.getTime();

/** Historial del corte: días válidos, distintos del de pago, con fechas (días exactos) en orden estricto. */
/** Cuántos cambios del día de corte guarda una tarjeta. */
const MAX_CUT_CHANGES = 24;

function assertCutHistory(history: readonly CutChange[], cutDay: number | undefined, dueDay: number): void {
  if (history.length === 0) return;
  assertDomain(cutDay !== undefined, 'Una tarjeta sin día de corte no tiene cortes anteriores.');
  // Cada cálculo recorre el historial: un tope evita que una copia dañada o un hábito raro lo haga lento.
  assertDomain(history.length <= MAX_CUT_CHANGES, `Ya cambiaste el día de corte de esta tarjeta ${MAX_CUT_CHANGES} veces: no se puede cambiar más.`);
  let previous = Number.NEGATIVE_INFINITY;
  for (const change of history) {
    assertDomain(isCutDay(change.cutDay), CUT_RANGE);
    assertDomain(change.cutDay !== dueDay, `Un día de corte anterior (${change.cutDay}) no puede ser el día de pago.`);
    assertDomain(isDay(change.until) && change.until.getTime() > previous, CUT_ORDER);
    previous = change.until.getTime();
  }
}

export interface CreditCardProps {
  id: string;
  name: string;
  dueDay: number;
  /** Día en que el banco cierra el extracto (1-31, distinto del día de pago). */
  cutDay?: number;
  /** Días de corte que ya no rigen, en orden: cada uno con el último día en que pudo cortar. Vacío si nunca cambió. */
  cutHistory?: readonly CutChange[];
  paymentAccountId: string;
  fee: CardFee;
  rate?: InterestRate;
  feeStartMonth: YearMonth;
  feesSettledThrough?: YearMonth;
}

/** Tarjeta de crédito: día de pago, cuenta desde la que se paga, cuota de manejo y tasa por defecto. */
export class CreditCard {
  private cutRule?: CutRule;

  private constructor(
    readonly id: string,
    readonly name: string,
    readonly dueDay: number,
    readonly paymentAccountId: string,
    readonly fee: CardFee,
    readonly feeStartMonth: YearMonth,
    readonly rate?: InterestRate,
    readonly feesSettledThrough?: YearMonth,
    readonly cutDay?: number,
    readonly cutHistory: readonly CutChange[] = [],
  ) {}

  /** Cuándo corta la tarjeta en cada extracto, con lo ya cortado antes de cada cambio; undefined sin día de corte. */
  get cuts(): CutRule | undefined {
    if (this.cutDay === undefined) return undefined;
    this.cutRule ??= cutSchedule(this.cutDay, this.cutHistory, this.dueDay);
    return this.cutRule;
  }

  /**
   * La tarjeta con otro día de corte desde `on` (día calendario): los extractos que ya cortaron conservan su corte.
   * Varios cambios el mismo día cuentan como uno; volver ese día al corte anterior deshace el cambio.
   */
  withCutDay(cutDay: number, on: Date): CreditCard {
    assertDomain(this.cutDay !== undefined, 'La tarjeta no tiene día de corte.');
    if (cutDay === this.cutDay) return this;
    const until = addDaysUTC(startOfDayUTC(on), -1);
    const last = this.cutHistory[this.cutHistory.length - 1];
    let history: CutChange[];
    if (last && last.until.getTime() === until.getTime()) {
      history = cutDay === last.cutDay ? this.cutHistory.slice(0, -1) : [...this.cutHistory];
    } else {
      history = [...this.cutHistory, { until, cutDay: this.cutDay }];
    }
    return CreditCard.create({ ...this.toProps(), cutDay, cutHistory: history });
  }

  static create(props: CreditCardProps): CreditCard {
    const name = props.name.trim();
    assertDomain(name.length > 0, 'El nombre de la tarjeta es obligatorio');
    assertDomain(Number.isInteger(props.dueDay) && props.dueDay >= 1 && props.dueDay <= 31, 'El día de pago debe estar entre 1 y 31');
    if (props.cutDay !== undefined) {
      assertDomain(isCutDay(props.cutDay), CUT_RANGE);
      assertDomain(props.cutDay !== props.dueDay, 'El día de corte no puede ser el mismo día de pago.');
    }
    const cutHistory = (props.cutHistory ?? []).map((c) => ({ until: c.until, cutDay: c.cutDay }));
    assertCutHistory(cutHistory, props.cutDay, props.dueDay);
    assertDomain(props.paymentAccountId.length > 0, 'La tarjeta necesita una cuenta de pago');
    if (props.fee.kind !== 'NONE') {
      assertDomain(props.fee.amount.isPositive(), 'La cuota de manejo debe ser mayor que cero');
    }
    assertDomain(YEAR_MONTH.test(props.feeStartMonth), 'El mes de inicio del manejo debe tener formato AAAA-MM');
    if (props.feesSettledThrough !== undefined) {
      assertDomain(YEAR_MONTH.test(props.feesSettledThrough), 'El último mes de manejo pagado debe tener formato AAAA-MM');
    }
    return new CreditCard(
      props.id,
      name,
      props.dueDay,
      props.paymentAccountId,
      props.fee,
      props.feeStartMonth,
      props.rate,
      props.feesSettledThrough,
      props.cutDay,
      cutHistory,
    );
  }

  toProps(): CreditCardProps {
    return {
      id: this.id,
      name: this.name,
      dueDay: this.dueDay,
      cutDay: this.cutDay,
      cutHistory: this.cutHistory,
      paymentAccountId: this.paymentAccountId,
      fee: this.fee,
      rate: this.rate,
      feeStartMonth: this.feeStartMonth,
      feesSettledThrough: this.feesSettledThrough,
    };
  }
}
