import { Money } from '../money/money';
import { startOfDayUTC } from '../shared/date';
import { assertDomain } from '../shared/domain-validation.error';
import { MAX_MV_PPM } from './interest-rate';
import { StatementAdjustment, validAdjustment } from './statement-adjustment';

export const MAX_INSTALLMENTS = 72;

export interface CardPurchaseProps {
  id: string;
  cardId: string;
  description: string;
  category?: string;
  amount: Money;
  installments: number;
  purchaseDate: Date;
  firstDueDate: Date;
  /** Tasa mensual en ppm copiada al crear la compra (0 = sin interés). */
  monthlyRatePpm: number;
  paidInstallments: number;
  /** Comisión cobrada en la compra (avance); de 0 hasta el monto. Por defecto 0. */
  commission?: Money;
  closedOn?: Date;
  /** Día de pago de la tarjeta al crear la compra (1-31); mantiene el 29-31 aunque la primera fecha caiga en fin de mes corto. */
  dueDayAnchor?: number;
  /** Lo que dijo el extracto del banco al cuadrar la compra; sin él, las cuotas salen del monto original. */
  adjustment?: StatementAdjustment;
}

function assertValidDate(date: Date, message: string): void {
  assertDomain(date instanceof Date && !Number.isNaN(date.getTime()), message);
}

/** Compra con tarjeta a cuotas. Las cuotas no se guardan: se calculan desde la compra (ver installments.ts). */
export class CardPurchase {
  private constructor(
    readonly id: string,
    readonly cardId: string,
    readonly description: string,
    readonly amount: Money,
    readonly installments: number,
    readonly purchaseDate: Date,
    readonly firstDueDate: Date,
    readonly monthlyRatePpm: number,
    readonly paidInstallments: number,
    readonly commission: Money,
    readonly category?: string,
    readonly closedOn?: Date,
    readonly dueDayAnchor?: number,
    readonly adjustment?: StatementAdjustment,
  ) {}

  static create(props: CardPurchaseProps): CardPurchase {
    const description = props.description.trim();
    assertDomain(description.length > 0, 'La descripción de la compra es obligatoria');
    assertDomain(props.amount.isPositive(), 'El monto de la compra debe ser mayor que cero');
    assertDomain(
      Number.isInteger(props.installments) && props.installments >= 1 && props.installments <= MAX_INSTALLMENTS,
      `Las cuotas deben ser un entero entre 1 y ${MAX_INSTALLMENTS}`,
    );
    assertValidDate(props.purchaseDate, 'La fecha de compra no es válida');
    assertValidDate(props.firstDueDate, 'La fecha de la primera cuota no es válida');
    const purchaseDate = startOfDayUTC(props.purchaseDate);
    const firstDueDate = startOfDayUTC(props.firstDueDate);
    assertDomain(firstDueDate.getTime() >= purchaseDate.getTime(), 'La primera cuota no puede ser anterior a la compra');
    assertDomain(Number.isSafeInteger(props.monthlyRatePpm) && props.monthlyRatePpm >= 0 && props.monthlyRatePpm <= MAX_MV_PPM,
      'La tasa mensual debe ser un entero entre 0 y 10 %',
    );
    assertDomain(
      props.dueDayAnchor === undefined || (Number.isInteger(props.dueDayAnchor) && props.dueDayAnchor >= 1 && props.dueDayAnchor <= 31),
      'El día de pago de referencia debe estar entre 1 y 31',
    );
    assertDomain(
      Number.isInteger(props.paidInstallments) && props.paidInstallments >= 0 && props.paidInstallments <= props.installments,
      'Las cuotas pagadas deben ir de 0 al total de cuotas',
    );
    const commission = props.commission ?? Money.zero(props.amount.currency);
    assertDomain(!commission.isNegative(), 'La comisión no puede ser negativa');
    assertDomain(!commission.greaterThan(props.amount), 'La comisión no puede ser mayor que el monto de la compra');
    let closedOn: Date | undefined;
    if (props.closedOn !== undefined) {
      assertValidDate(props.closedOn, 'La fecha de cierre no es válida');
      closedOn = startOfDayUTC(props.closedOn);
    }
    let adjustment: StatementAdjustment | undefined;
    if (props.adjustment !== undefined) {
      assertDomain(closedOn === undefined, 'Una compra liquidada no se puede cuadrar con el extracto');
      adjustment = validAdjustment(props.adjustment, props.amount.currency);
    }
    return new CardPurchase(
      props.id,
      props.cardId,
      description,
      props.amount,
      props.installments,
      purchaseDate,
      firstDueDate,
      props.monthlyRatePpm,
      props.paidInstallments,
      commission,
      props.category?.trim() || undefined,
      closedOn,
      props.dueDayAnchor,
      adjustment,
    );
  }

  get isClosed(): boolean {
    return this.closedOn !== undefined;
  }

  /** Marca como pagadas las cuotas hasta la número `through` (repetirlo con el mismo valor no cambia nada). */
  markPaid(through: number): CardPurchase {
    assertDomain(!this.isClosed, 'La compra está cerrada');
    assertDomain(
      Number.isInteger(through) && through >= this.paidInstallments && through <= this.installments,
      'La cuota indicada no es válida',
    );
    return CardPurchase.create({ ...this.toProps(), paidInstallments: through });
  }

  /** Deshace el último pago; sin pagos, devuelve la misma compra. */
  undoLastPayment(): CardPurchase {
    assertDomain(!this.isClosed, 'La compra está cerrada');
    if (this.paidInstallments === 0) return this;
    return CardPurchase.create({ ...this.toProps(), paidInstallments: this.paidInstallments - 1 });
  }

  /** Cuadra la compra con el extracto: reemplaza el ajuste anterior, si lo había. */
  adjust(adjustment: StatementAdjustment): CardPurchase {
    return CardPurchase.create({ ...this.toProps(), adjustment });
  }

  /** Quita el ajuste: la compra vuelve a sus cuotas originales. */
  withoutAdjustment(): CardPurchase {
    const { adjustment: _removed, ...props } = this.toProps();
    return CardPurchase.create(props);
  }

  close(on: Date): CardPurchase {
    assertDomain(!this.isClosed, 'La compra ya está cerrada');
    assertValidDate(on, 'La fecha de cierre no es válida');
    assertDomain(startOfDayUTC(on).getTime() >= this.purchaseDate.getTime(), 'El cierre no puede ser anterior a la compra');
    return CardPurchase.create({ ...this.toProps(), closedOn: on });
  }

  toProps(): CardPurchaseProps {
    return {
      id: this.id,
      cardId: this.cardId,
      description: this.description,
      category: this.category,
      amount: this.amount,
      installments: this.installments,
      purchaseDate: this.purchaseDate,
      firstDueDate: this.firstDueDate,
      monthlyRatePpm: this.monthlyRatePpm,
      paidInstallments: this.paidInstallments,
      commission: this.commission,
      closedOn: this.closedOn,
      dueDayAnchor: this.dueDayAnchor,
      adjustment: this.adjustment,
    };
  }
}
