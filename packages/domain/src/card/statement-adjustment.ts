import { Money } from '../money/money';
import { startOfDayUTC } from '../shared/date';
import { assertDomain } from '../shared/domain-validation.error';
import type { CardPurchase } from './card-purchase';
import { MAX_INSTALLMENTS } from './card-purchase';
import { buildInstallmentPlan, equalInstallments, Installment } from './installments';

/**
 * Lo que dice el extracto del banco sobre una compra, escrito por el dueño para cuadrar la app con el banco.
 * Desde que existe, las cuotas de la compra salen de aquí y no del monto original.
 */
export interface StatementAdjustment {
  /** Día en que se cuadró. */
  madeOn: Date;
  /** Último orden de pago (`seq`) de la tarjeta al cuadrar; 0 si no tenía. Los pagos hasta él ya están en el extracto. */
  afterSeq: number;
  /** Fecha límite del extracto: la próxima fecha de pago de la tarjeta ese día. */
  dueDate: Date;
  /** Capital que cobra este extracto (≥ 0). */
  capital: Money;
  /** Intereses que cobra este extracto (≥ 0): ya fijados, no se estiman. */
  interest: Money;
  /** Capital que queda después de este extracto (≥ 0). */
  balance: Money;
  /** Cuotas en que se reparte el saldo: de 1 a 72 si hay saldo; 0 si no. */
  remaining: number;
  /** Vencimiento de la primera de esas cuotas: después de la fecha límite. */
  nextDueDate: Date;
  /**
   * Día de pago de la tarjeta al cuadrar: las cuotas del saldo vencen ese día cada mes (o el último del mes si no existe).
   * Sin él (ajustes guardados antes de que existiera) se usa el de la compra.
   */
  dueDayAnchor?: number;
}

/** Una cuota del plan de una compra; `fixedInterest` si su interés lo fijó el extracto. */
export interface PlanInstallment extends Installment {
  fixedInterest: boolean;
}

const validDate = (date: Date, message: string): Date => {
  assertDomain(date instanceof Date && !Number.isNaN(date.getTime()), message);
  return startOfDayUTC(date);
};

/** Valida el ajuste de una compra en `currency` y lo devuelve con las fechas al inicio del día. */
export function validAdjustment(a: StatementAdjustment, currency: string): StatementAdjustment {
  const madeOn = validDate(a.madeOn, 'La fecha del ajuste no es válida');
  const dueDate = validDate(a.dueDate, 'La fecha límite del extracto no es válida');
  const nextDueDate = validDate(a.nextDueDate, 'La fecha de la siguiente cuota no es válida');
  assertDomain(Number.isSafeInteger(a.afterSeq) && a.afterSeq >= 0, 'El último pago al cuadrar no es válido');
  for (const [money, label] of [
    [a.capital, 'El capital'],
    [a.interest, 'Los intereses'],
    [a.balance, 'El saldo'],
  ] as const) {
    assertDomain(money.currency === currency, `${label} debe estar en ${currency}`);
    assertDomain(!money.isNegative(), `${label} no puede ser negativo`);
  }
  assertDomain(a.capital.isPositive() || a.interest.isPositive() || a.balance.isPositive(), 'El extracto no cobra nada de esta compra ni le deja saldo');
  if (a.balance.isPositive()) {
    assertDomain(
      Number.isInteger(a.remaining) && a.remaining >= 1 && a.remaining <= MAX_INSTALLMENTS,
      `Las cuotas que faltan deben ser un entero entre 1 y ${MAX_INSTALLMENTS}`,
    );
  } else {
    assertDomain(a.remaining === 0, 'Sin saldo no quedan cuotas: escribe 0');
  }
  assertDomain(nextDueDate.getTime() > dueDate.getTime(), 'La siguiente cuota debe ser después de la fecha límite');
  assertDomain(a.dueDayAnchor === undefined || (Number.isInteger(a.dueDayAnchor) && a.dueDayAnchor >= 1 && a.dueDayAnchor <= 31), 'El día de pago del ajuste no es válido');
  return { ...a, madeOn, dueDate, nextDueDate };
}

/**
 * Cuotas de una compra cuadrada: la del extracto (capital e interés escritos, interés fijo; no está si ambos son 0)
 * y luego el saldo en `remaining` cuotas mensuales iguales desde `nextDueDate`, con interés estimado sobre el saldo.
 * Se numeran desde 1.
 */
export function adjustedInstallments(
  a: StatementAdjustment,
  terms: { monthlyRatePpm: number; dueDayAnchor?: number; currency: string },
): PlanInstallment[] {
  const plan: PlanInstallment[] = [];
  if (a.capital.isPositive() || a.interest.isPositive()) {
    plan.push({
      number: 1,
      dueDate: a.dueDate,
      capital: a.capital,
      interest: a.interest,
      total: a.capital.add(a.interest),
      balanceBefore: a.capital.add(a.balance),
      fixedInterest: true,
    });
  }
  if (a.remaining > 0) {
    const offset = plan.length;
    const rest = equalInstallments({
      total: a.balance.amount,
      count: a.remaining,
      firstDueDate: a.nextDueDate,
      dueDayAnchor: terms.dueDayAnchor,
      monthlyRatePpm: terms.monthlyRatePpm,
      currency: terms.currency,
    });
    for (const i of rest) plan.push({ ...i, number: i.number + offset, fixedInterest: false });
  }
  return plan;
}

/**
 * Cuántas filas del comienzo del plan no cuentan como cuota: la del extracto cuando solo cobra intereses (no tiene
 * capital). Así la tarjeta, Inicio y la proyección numeran igual: «cuota 1 de 3» es la primera con capital.
 */
export function uncountedRows(purchase: CardPurchase): number {
  const a = purchase.adjustment;
  return a && a.capital.isZero() && a.interest.isPositive() ? 1 : 0;
}

/** Cómo se llama la fila `number` (desde 1) de un plan de `total` filas en los compromisos. */
export function installmentLabel(purchase: CardPurchase, number: number, total: number): string {
  const skip = uncountedRows(purchase);
  return number <= skip ? 'intereses del extracto' : `cuota ${number - skip}/${total - skip}`;
}

/** Plan de cuotas de una compra sin pagos: el del ajuste si está cuadrada; si no, el del monto original. */
export function purchasePlan(purchase: CardPurchase): PlanInstallment[] {
  const adjustment = purchase.adjustment;
  if (!adjustment) return buildInstallmentPlan(purchase).map((i) => ({ ...i, fixedInterest: false }));
  return adjustedInstallments(adjustment, {
    monthlyRatePpm: purchase.monthlyRatePpm,
    dueDayAnchor: adjustment.dueDayAnchor ?? purchase.dueDayAnchor,
    currency: purchase.amount.currency,
  });
}
