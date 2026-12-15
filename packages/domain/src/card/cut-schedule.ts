import { addDaysUTC } from '../shared/date';
import { cutBefore, cutOnOrAfter, dueAfter } from './billing-cycle';

/** Un día de corte que ya no rige: aplicó a los extractos que cortaron hasta `until` inclusive. */
export interface CutChange {
  until: Date;
  cutDay: number;
}

/**
 * Cuándo corta la tarjeta. Cada extracto se identifica por su fecha de pago: su corte es el último antes de ella.
 * Con un solo día de corte es el calendario de siempre; si el día cambió, lo ya cortado se conserva.
 */
export interface CutRule {
  /** El día de corte vigente. */
  readonly cutDay: number;
  /** Corte del extracto que se paga en `due`. */
  cutForDue(due: Date): Date;
  /** Corte del extracto anterior al que se paga en `due`. */
  previousCut(due: Date): Date;
  /** Primer corte de un extracto en `date` o después: cierra el ciclo al que pertenece esa fecha. */
  cutOnOrAfter(date: Date): Date;
}

/** Un día de corte o la regla completa (con historial). */
export type CutInput = number | CutRule;

/** Un solo día de corte: el calendario de siempre. */
export function fixedCut(cutDay: number): CutRule {
  return {
    cutDay,
    cutForDue: (due) => cutBefore(due, cutDay),
    previousCut: (due) => cutBefore(cutBefore(due, cutDay), cutDay),
    cutOnOrAfter: (date) => cutOnOrAfter(date, cutDay),
  };
}

/** La regla de un día de corte o de una regla ya armada. */
export function cutRuleOf(input: CutInput): CutRule {
  return typeof input === 'number' ? fixedCut(input) : input;
}

/** Fecha de pago (día `dueDay`, ajustado a fin de mes) estrictamente anterior a `date`. */
function dueBefore(date: Date, dueDay: number): Date {
  let due = dueAfter(addDaysUTC(date, -32), dueDay);
  while (dueAfter(due, dueDay).getTime() < date.getTime()) due = dueAfter(due, dueDay);
  return due;
}

interface Segment {
  /** Último día (ms) en que pudo cortar este día; Infinity el vigente. */
  until: number;
  cutDay: number;
}

/**
 * El corte con historial: `history` en orden, cada tramo con el último día en que rigió; después, `cutDay`.
 * El extracto que se paga en una fecha conserva el corte de su tramo si ese corte cae dentro del tramo (ya pasó al
 * cambiar); si no, lo corta el día siguiente, nunca antes del primer día de ese tramo. `dueDay` (el día de pago de la
 * tarjeta) define cuáles son los extractos.
 */
export function cutSchedule(cutDay: number, history: readonly CutChange[], dueDay: number): CutRule {
  if (history.length === 0) return fixedCut(cutDay);
  const segments: Segment[] = [...history.map((h) => ({ until: h.until.getTime(), cutDay: h.cutDay })), { until: Number.POSITIVE_INFINITY, cutDay }];

  const cutForDue = (due: Date): Date => {
    let floor = Number.NEGATIVE_INFINITY;
    for (const segment of segments) {
      const cut = cutBefore(due, segment.cutDay);
      if (cut.getTime() <= segment.until) return cut.getTime() >= floor ? cut : new Date(floor);
      floor = addDaysUTC(new Date(segment.until), 1).getTime();
    }
    /* c8 ignore next */
    throw new Error('El último tramo del corte no tiene fin.');
  };

  return {
    cutDay,
    cutForDue,
    previousCut: (due) => {
      const to = cutForDue(due);
      // Como siempre: el corte anterior a este con el día de su tramo (en el primero, exactamente igual que antes).
      const index = segments.findIndex((segment) => to.getTime() <= segment.until);
      const usual = cutBefore(to, segments[index].cutDay);
      if (index === 0) return usual;
      // El corte del extracto anterior con otro corte (a fin de mes dos fechas de pago comparten corte).
      let previous = dueBefore(due, dueDay);
      while (cutForDue(previous).getTime() >= to.getTime()) previous = dueBefore(previous, dueDay);
      const statement = cutForDue(previous).getTime();
      const before = segments[index - 1];
      if (statement <= before.until) {
        // Primer extracto del tramo: empieza después del último corte viejo. Con pago a fin de mes ese corte puede no
        // tener fecha de pago propia (no sale de `statement`), pero igual cerró un periodo.
        const lastOld = cutBefore(addDaysUTC(new Date(before.until), 1), before.cutDay).getTime();
        return new Date(Math.max(statement, lastOld));
      }
      // Si no, el más reciente entre el extracto anterior y el corte de siempre del tramo.
      return statement > usual.getTime() ? new Date(statement) : usual;
    },
    cutOnOrAfter: (date) => {
      // Antes del primer cambio, el calendario de siempre (a fin de mes hay cortes sin fecha de pago propia).
      const usual = cutOnOrAfter(date, segments[0].cutDay);
      if (usual.getTime() <= segments[0].until) return usual;
      // Después, un extracto corta antes de su fecha de pago: el primero con corte en `date` o después se paga después de `date`.
      let due = dueAfter(date, dueDay);
      while (cutForDue(due).getTime() < date.getTime()) due = dueAfter(due, dueDay);
      return cutForDue(due);
    },
  };
}
