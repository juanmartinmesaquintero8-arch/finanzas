import type { CommitmentView, MoneyView } from './types';

/** Una línea de «Próximos compromisos»: un compromiso tal cual, o el pago de una tarjeta en una fecha. */
export type UpcomingLine =
  | { kind: 'single'; key: string; commitment: CommitmentView }
  | {
      kind: 'card';
      key: string;
      cardId: string;
      title: string;
      accountId: string;
      date: string;
      amount: MoneyView;
      /** Qué incluye el pago, p. ej. «4 cuotas, intereses y manejo». */
      summary: string;
    };

/** Lo que reúne el pago de una tarjeta en una fecha. */
export interface CardPaymentParts {
  installments: number;
  commissions: number;
  fee: boolean;
  interest: boolean;
  overdue: boolean;
}

/** «y» pasa a «e» delante de una palabra que suena «i» (intereses), pero no delante de «hie»/«hia». */
function and(next: string): string {
  return /^h?i(?![aeiouáéíóú])/i.test(next) ? 'e' : 'y';
}

function joinSpanish(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  const last = words[words.length - 1]!;
  return `${words.slice(0, -1).join(', ')} ${and(last)} ${last}`;
}

/** Resumen corto y siempre cierto de lo que trae el pago: «1 cuota», «4 cuotas e intereses», «Manejo»… */
export function cardPaymentSummary(parts: CardPaymentParts): string {
  const words: string[] = [];
  if (parts.installments > 0) words.push(`${parts.installments} ${parts.installments === 1 ? 'cuota' : 'cuotas'}`);
  if (parts.interest) words.push('intereses');
  if (parts.fee) words.push('manejo');
  if (parts.commissions > 0) words.push(parts.commissions === 1 ? 'comisión' : 'comisiones');
  const text = joinSpanish(words);
  const sentence = text.charAt(0).toUpperCase() + text.slice(1);
  return parts.overdue ? `${sentence} · incluye lo vencido` : sentence;
}

interface Group {
  line: Extract<UpcomingLine, { kind: 'card' }>;
  total: bigint;
  parts: CardPaymentParts;
}

/**
 * Junta en una sola línea los compromisos de la misma tarjeta en la misma fecha, en una pasada.
 * Cada grupo queda donde aparece su primer compromiso, así el orden por fecha no cambia; los demás compromisos
 * quedan igual. La suma es exacta: no se agrega ni se quita nada. Sin datos de tarjeta no agrupa nada.
 */
export function upcomingLines(commitments: readonly CommitmentView[]): UpcomingLine[] {
  const lines: UpcomingLine[] = [];
  const groups = new Map<string, Group>();
  commitments.forEach((c, index) => {
    if (!c.card) {
      lines.push({ kind: 'single', key: `${c.scheduledExpenseId}-${c.date}-${c.description}-${index}`, commitment: c });
      return;
    }
    const key = `card-${c.card.cardId}-${c.date}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        line: { kind: 'card', key, cardId: c.card.cardId, title: `Pago de ${c.card.cardName.trim() || 'tarjeta'}`, accountId: c.accountId, date: c.date, amount: c.amount, summary: '' },
        total: 0n,
        parts: { installments: 0, commissions: 0, fee: false, interest: false, overdue: false },
      };
      groups.set(key, group);
      lines.push(group.line);
    }
    const { parts } = group;
    group.total += BigInt(c.amount.amount);
    if (c.card.part === 'INSTALLMENT') parts.installments += 1;
    else if (c.card.part === 'COMMISSION') parts.commissions += 1;
    else parts.fee = true;
    parts.interest ||= c.card.hasInterest;
    parts.overdue ||= c.card.overdue;
  });
  for (const { line, total, parts } of groups.values()) {
    line.amount = { amount: total.toString(), currency: line.amount.currency };
    line.summary = cardPaymentSummary(parts);
  }
  return lines;
}
