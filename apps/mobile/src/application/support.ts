import {
  DomainValidationError,
  InvalidMoneyError,
  Money,
  UnknownAccountError,
  startOfDayUTC,
  type AccountRepository,
  type CardPaymentRepository,
  type CardPurchaseRepository,
  type CreditCardRepository,
  type ScheduledExpenseRepository,
  type ScheduledIncomeRepository,
  type TransactionRepository,
} from '@finanzas/domain';
import type { ActionResult } from '@finanzas/ui';
import type { IdbLedgerStore } from '@/data/idb-ledger-store';
import type { ChangeBus } from './change-bus';
import { MAX_TEXT, isInt64 } from './limits';

export const CURRENCY = 'COP';

/** Todo lo que necesitan los servicios; se inyecta para poder probarlos con relojes e ids falsos. */
export interface ServiceContext {
  accounts: AccountRepository & { delete(id: string): Promise<void> };
  transactions: TransactionRepository;
  scheduled: ScheduledExpenseRepository;
  scheduledIncomes: ScheduledIncomeRepository;
  cards: CreditCardRepository;
  purchases: CardPurchaseRepository;
  cardPayments: CardPaymentRepository;
  ledger: IdbLedgerStore;
  bus: ChangeBus;
  now: () => Date;
  newId: () => string;
}

/** Error esperable (el usuario puede corregirlo): su mensaje se muestra tal cual. */
export class AppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(`No encontramos ${what}.`);

const INTEGER = /^-?\d+$/;

/** `subject` es lo que nombra el mensaje de error: «El monto», «La comisión»… */
export function parseMoney(raw: string, subject = 'El monto'): Money {
  const text = String(raw).trim();
  if (!INTEGER.test(text)) throw new InvalidMoneyError(`${subject} debe ser un número entero: ${text}`);
  const value = BigInt(text);
  if (!isInt64(value)) throw new InvalidMoneyError(`${subject} es demasiado grande.`);
  return Money.of(value, CURRENCY);
}

const TEXT_MESSAGES = {
  name: 'El nombre no puede superar 80 caracteres.',
  description: 'La descripción no puede superar 160 caracteres.',
  category: 'La categoría no puede superar 60 caracteres.',
} as const;

/** Frena textos más largos que lo que la copia de seguridad garantiza recuperar. Mide el texto ya recortado. */
export function assertTextLength(field: keyof typeof TEXT_MESSAGES, value: string | undefined | null): void {
  if (typeof value === 'string' && value.trim().length > MAX_TEXT[field]) throw new DomainValidationError(TEXT_MESSAGES[field]);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM-DD' (o ISO completo) normalizado al día UTC. */
export function parseDay(raw: string): Date {
  const date = new Date(DAY.test(raw) ? `${raw}T00:00:00Z` : raw);
  if (Number.isNaN(date.getTime())) throw new DomainValidationError(`Fecha inválida: ${raw}`);
  return startOfDayUTC(date);
}

export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

const GENERIC_ERROR = 'Ocurrió un error inesperado. Intenta de nuevo.';

/** El usuario puede corregirlo (una fecha, un monto); cualquier otro fallo es inesperado y sirve reintentar. */
export function isExpected(e: unknown): e is Error {
  return e instanceof AppError || e instanceof DomainValidationError || e instanceof InvalidMoneyError || e instanceof UnknownAccountError;
}

/** Convierte cualquier fallo en un mensaje simple en español; nunca lanza al componente. */
export function toMessage(e: unknown): string {
  return isExpected(e) ? e.message : GENERIC_ERROR;
}

/** Ejecuta una escritura y avisa del cambio sólo si salió bien. */
export async function writeAction(ctx: Pick<ServiceContext, 'bus'>, action: () => Promise<string | void>): Promise<ActionResult> {
  let notice: string | void;
  try {
    notice = await action();
  } catch (e) {
    return { ok: false, error: toMessage(e) };
  }
  ctx.bus.emit();
  return notice ? { ok: true, notice } : { ok: true };
}
