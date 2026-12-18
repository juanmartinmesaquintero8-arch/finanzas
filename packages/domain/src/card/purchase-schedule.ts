import { Money } from '../money/money';
import { addDaysUTC, startOfDayUTC } from '../shared/date';
import { assertDomain } from '../shared/domain-validation.error';
import { cutBefore, isBilled, nextPaymentDate } from './billing-cycle';
import { lowerCapitals, shortenCapitals } from './capital-recalc';
import { Allocation, CardPayment, ExtraMode } from './card-payment';
import { CardPurchase } from './card-purchase';
import type { CutInput } from './cut-schedule';
import { interestOn } from './installments';
import { PlanInstallment, purchasePlan } from './statement-adjustment';

/** Estado de una cuota calculado desde la compra y los pagos (eventos). */
export interface ScheduledInstallment {
  number: number;
  dueDate: Date;
  /** Corte que genera la cuota: su interés se calcula sobre el capital aún debido ese día. */
  cutDate: Date;
  capitalDue: Money;
  interestDue: Money;
  capitalPaid: Money;
  interestPaid: Money;
  /** (capitalDue + interestDue) − (capitalPaid + interestPaid), nunca negativo. */
  remaining: Money;
  /** Parte de `capitalPaid` pagada cuando la cuota aún no estaba facturada (`isBilled` falso el día del pago): adelanto. */
  capitalAdvanced: Money;
}

const time = (date: Date): number => startOfDayUTC(date).getTime();

/**
 * Corte de cada cuota. Sin corte: la 1 la fecha de compra y la k el vencimiento de k − 1.
 * Con corte: el último corte antes del vencimiento, nunca antes del vencimiento anterior (ni de la compra),
 * para que pagar a tiempo siempre cuente en la cuota siguiente. Siempre queda antes del vencimiento propio.
 * En una compra cuadrada, la primera cuota del saldo no corta antes de la fecha límite del extracto, y la cuota
 * del extracto ya está facturada el día del ajuste (el dueño la copió de un extracto que ya salió).
 */
function cutDates(purchase: CardPurchase, plan: readonly PlanInstallment[], cutDay?: CutInput): Date[] {
  const adjustment = purchase.adjustment;
  return plan.map((inst, k) => {
    const floor = k > 0 ? plan[k - 1].dueDate : adjustment && !inst.fixedInterest ? adjustment.dueDate : purchase.purchaseDate;
    const cut = cutOf(inst.dueDate, floor, cutDay);
    if (!adjustment || !inst.fixedInterest) return cut;
    const dayBefore = addDaysUTC(adjustment.madeOn, -1);
    return dayBefore.getTime() < cut.getTime() ? dayBefore : cut;
  });
}

/**
 * Corte de una cuota que vence en `dueDate`: el del extracto de esa fecha (el último corte antes de ella; si el corte
 * cambió, el que regía), no antes de `floor`, y siempre antes de vencer.
 */
function cutOf(dueDate: Date, floor: Date, cutDay?: CutInput): Date {
  let cut = floor;
  if (cutDay !== undefined) {
    const statement = typeof cutDay === 'number' ? cutBefore(dueDate, cutDay) : cutDay.cutForDue(dueDate);
    if (statement.getTime() > floor.getTime()) cut = statement;
  }
  return cut.getTime() < dueDate.getTime() ? cut : addDaysUTC(dueDate, -1);
}

/** Corte y vencimiento de la cuota 1 original de la compra (sin ajuste): con ella se factura la comisión. */
export function firstInstallmentBilling(purchase: CardPurchase, cutDay?: CutInput): { cutDate: Date; dueDate: Date } {
  const dueDate = purchase.firstDueDate;
  return { cutDate: cutOf(dueDate, purchase.purchaseDate, cutDay), dueDate };
}

interface Row {
  capitalDue: bigint;
  interestDue: bigint;
  capitalPaid: bigint;
  interestPaid: bigint;
  capitalAdvanced: bigint;
  exists: boolean;
  touched: boolean;
  /** Interés fijado por el extracto: no se recalcula. */
  fixed: boolean;
}

function sortedBySeq(payments: readonly CardPayment[]): CardPayment[] {
  return [...payments].sort((a, b) => a.seq - b.seq);
}

type PurchaseAllocation = Exclude<Allocation, { kind: 'FEE' }>;

/** Partes de cada reparto por compra, ya separadas. El reparto de un pago no cambia después de crearlo. */
const allocationsByPurchase = new WeakMap<readonly Allocation[], ReadonlyMap<string, PurchaseAllocation[]>>();
const NONE: readonly PurchaseAllocation[] = [];

/**
 * Las partes de un pago que son de una compra, en su orden. El reparto se separa una sola vez: un pago toca casi todas
 * las compras de la tarjeta y recorrerlo entero por cada una costaría el cuadrado.
 */
function allocationsFor(payment: CardPayment, purchaseId: string): readonly PurchaseAllocation[] {
  const { allocations } = payment;
  let byPurchase = allocationsByPurchase.get(allocations);
  if (!byPurchase) {
    const parts = new Map<string, PurchaseAllocation[]>();
    for (const a of allocations) {
      if (a.kind === 'FEE') continue;
      const list = parts.get(a.purchaseId);
      if (list) list.push(a);
      else parts.set(a.purchaseId, [a]);
    }
    byPurchase = parts;
    allocationsByPurchase.set(allocations, parts);
  }
  return byPurchase.get(purchaseId) ?? NONE;
}

/**
 * Recalcula el capital de las cuotas que siguen a la última tocada, con `extra` de menos.
 * Antes, todo lo anterior a esas cuotas y todo lo vencido al día del pago debe estar pagado por completo. La única
 * excepción es el interés de una cuota cuyo corte aún no llega el día del pago (`cuts[k] ≥ paidOn`): todavía no está
 * fijado y se fija después con el capital que quede; su capital sí tiene que estar pagado.
 */
function applyExtra(
  rows: Row[],
  extra: bigint,
  mode: ExtraMode | undefined,
  dates: { dueDates: readonly Date[]; cuts: readonly Date[] },
  paidOn: number,
): void {
  let start = 0;
  rows.forEach((row, idx) => {
    if (row.touched) start = idx + 1;
  });
  rows.forEach((row, idx) => {
    if (!row.exists || (idx >= start && dates.dueDates[idx].getTime() >= paidOn)) return;
    const interestOpen = !row.fixed && dates.cuts[idx].getTime() >= paidOn;
    const settled = row.capitalPaid === row.capitalDue && (row.interestPaid === row.interestDue || interestOpen);
    assertDomain(settled, 'Antes de abonar de más hay que pagar lo facturado.');
  });
  const future = rows.map((row, idx) => ({ row, idx })).filter(({ row, idx }) => idx >= start && row.exists);
  const old = future.map(({ row }) => row.capitalDue);
  const balance = old.reduce((a, b) => a + b, 0n) - extra;
  const next = mode === 'LOWER' ? lowerCapitals(old, balance) : shortenCapitals(old, balance);
  future.forEach(({ row }, i) => {
    if (i < next.length) row.capitalDue = next[i];
    else row.exists = false;
  });
}

/**
 * Cuotas de una compra con los pagos aplicados (una fila por cuota que siga existiendo).
 * - Las `paidInstallments` heredadas cuentan como pagadas, con capital e interés del plan.
 * - Interés de la cuota k = round_half_up(O_k · ppm / 10^6), con O_k = D − capital pagado hasta su corte
 *   (pagos con fecha ≤ corte), fijado cuando el corte pasa.
 * - Como el banco, desde el primer pago nuevo: si el corte es anterior al primer pago (evento) de la tarjeta,
 *   las cuotas anteriores sin pagos registrados se suponen pagadas a tiempo, como hoy; desde el primer evento,
 *   todo el capital no pagado cuenta en O_k. Una tarjeta sin eventos queda exactamente como hoy.
 * - `on` (hoy, día calendario de Colombia): las cuotas cuyo corte es hoy o después, y aún no fijadas por un pago
 *   posterior, se proyectan suponiendo que lo anterior se paga a tiempo. Sin `on` no se proyecta.
 * - Plata de más: recálculo SHORTEN o LOWER de las cuotas que siguen, en orden de `seq`; las fechas no cambian.
 * - `capitalAdvanced`: capital pagado a una cuota que el día del pago no estaba facturada (`isBilled` con la próxima
 *   fecha de pago según `dueDay`, el de la tarjeta; sin él, el día de pago de la compra). Es la misma regla del reparto.
 * Sin pagos, o pagando cada cuota completa en su fecha, es idéntico a `buildInstallmentPlan`.
 * Uso interno del paquete (no se exporta): fuera de él se usa `purchaseSchedule`, que exige `on`.
 * Sin `on` solo sirve para el capital, que no depende de la proyección.
 */
export function computeSchedule(
  purchase: CardPurchase,
  payments: readonly CardPayment[],
  cutDay?: CutInput,
  on?: Date,
  dueDay?: number,
): ScheduledInstallment[] {
  const plan = purchasePlan(purchase);
  // Día de pago para decidir si una cuota ya estaba facturada al pagarla: el de la tarjeta; si no se da, el de la compra.
  const payDay = dueDay ?? purchase.dueDayAnchor ?? purchase.firstDueDate.getUTCDate();
  const currency = purchase.amount.currency;
  const adjustment = purchase.adjustment;
  // Cuadrada con el extracto: las cuotas heredadas y los pagos hasta `afterSeq` ya están en el extracto.
  const inherited = adjustment ? 0 : purchase.paidInstallments;
  const counted = adjustment ? payments.filter((p) => p.seq > adjustment.afterSeq) : payments;
  const own = sortedBySeq(counted).filter((p) => allocationsFor(p, purchase.id).length > 0);
  assertDomain(!purchase.isClosed || own.length === 0, 'La compra está cerrada');

  const rows: Row[] = plan.map((inst) => {
    const paid = inst.number <= inherited;
    return {
      capitalDue: inst.capital.amount,
      interestDue: inst.interest.amount,
      capitalPaid: paid ? inst.capital.amount : 0n,
      interestPaid: paid ? inst.interest.amount : 0n,
      capitalAdvanced: 0n,
      exists: !purchase.isClosed || paid,
      touched: paid,
      fixed: inst.fixedInterest,
    };
  });

  const cuts = cutDates(purchase, plan, purchase.isClosed ? undefined : cutDay);
  const dueDates = plan.map((i) => i.dueDate);
  const debt = plan.reduce((a, i) => a + i.capital.amount, 0n);
  let capitalPaid = plan.slice(0, inherited).reduce((a, i) => a + i.capital.amount, 0n);
  let frozen = inherited;
  const firstEvent = counted.reduce(
    (min, p) => (p.cardId === purchase.cardId ? Math.min(min, time(p.paidOn)) : min),
    Number.POSITIVE_INFINITY,
  );
  const projectFrom = on === undefined ? Number.POSITIVE_INFINITY : time(on);

  const freeze = (k: number, final: boolean): void => {
    const row = rows[k];
    if (!row.exists || row.fixed) return;
    const cut = cuts[k].getTime();
    const earlier = rows.slice(0, k).filter((r) => r.exists);
    let assumed = 0n;
    if (cut < firstEvent) {
      // Como hoy: las cuotas anteriores sin ningún pago se suponen pagadas a tiempo.
      assumed = earlier.reduce((a, r) => (r.touched ? a : a + r.capitalDue), 0n);
    } else if (final && cut >= projectFrom) {
      // Corte futuro: se proyecta pagando a tiempo todo lo anterior.
      assumed = earlier.reduce((a, r) => a + r.capitalDue - r.capitalPaid, 0n);
    }
    row.interestDue = interestOn(debt - capitalPaid - assumed, purchase.monthlyRatePpm);
  };
  // Fija el interés de cada cuota cuyo corte ya pasó, con lo que se sabía ese día.
  const freezeThrough = (limit: number, final = false): void => {
    while (frozen < rows.length && cuts[frozen].getTime() < limit) {
      freeze(frozen, final);
      frozen++;
    }
  };

  for (const payment of own) {
    const paidOn = time(payment.paidOn);
    const until = nextPaymentDate(payment.paidOn, payDay).getTime();
    freezeThrough(paidOn);
    let extra = 0n;
    for (const a of allocationsFor(payment, purchase.id)) {
      if (a.kind === 'COMMISSION') continue;
      if (a.kind === 'EXTRA') {
        extra += a.capital.amount;
        continue;
      }
      const row = rows[a.number - 1];
      assertDomain(a.number > inherited && row !== undefined && row.exists, 'La cuota indicada no es válida');
      row.capitalPaid += a.capital.amount;
      row.interestPaid += a.interest.amount;
      if (!isBilled({ cutDate: cuts[a.number - 1], dueDate: plan[a.number - 1].dueDate }, paidOn, until)) {
        row.capitalAdvanced += a.capital.amount;
      }
      row.touched = true;
      assertDomain(row.capitalPaid <= row.capitalDue, 'El pago supera el capital de la cuota');
      capitalPaid += a.capital.amount;
    }
    if (extra > 0n) {
      applyExtra(rows, extra, payment.extraMode, { dueDates, cuts }, paidOn);
      capitalPaid += extra;
    }
  }
  freezeThrough(Number.POSITIVE_INFINITY, true);
  for (const row of rows) assertDomain(row.interestPaid <= row.interestDue, 'El interés pagado supera el de la cuota');

  const out: ScheduledInstallment[] = [];
  rows.forEach((row, k) => {
    if (!row.exists) return;
    const remaining = row.capitalDue + row.interestDue - row.capitalPaid - row.interestPaid;
    out.push({
      number: k + 1,
      dueDate: plan[k].dueDate,
      cutDate: cuts[k],
      capitalDue: Money.of(row.capitalDue, currency),
      interestDue: Money.of(row.interestDue, currency),
      capitalPaid: Money.of(row.capitalPaid, currency),
      interestPaid: Money.of(row.interestPaid, currency),
      remaining: Money.of(remaining > 0n ? remaining : 0n, currency),
      capitalAdvanced: Money.of(row.capitalAdvanced, currency),
    });
  });
  return out;
}

/**
 * Cuotas de una compra con los pagos aplicados, al día `on` (hoy, día calendario de Colombia como fecha UTC
 * a medianoche). `on` es obligatorio: sin él, los intereses de las cuotas aún sin corte no se proyectan.
 * `dueDay`, el día de pago de la tarjeta, también: con el de la compra se podría contar mal el adelanto.
 * Las reglas están en `computeSchedule`.
 */
export function purchaseSchedule(
  purchase: CardPurchase,
  payments: readonly CardPayment[],
  cutDay: CutInput | undefined,
  on: Date,
  dueDay: number,
): ScheduledInstallment[] {
  assertDomain(on instanceof Date && !Number.isNaN(on.getTime()), 'Falta el día de hoy para calcular las cuotas');
  return computeSchedule(purchase, payments, cutDay, on, dueDay);
}
