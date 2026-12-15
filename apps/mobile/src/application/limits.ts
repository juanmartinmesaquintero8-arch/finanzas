import type { CardPurchase } from '@finanzas/domain';

/** Rango de un entero de 64 bits con signo: lo que la base de datos y la API pueden guardar. */
export const INT64_MIN = -(2n ** 63n);
export const INT64_MAX = 2n ** 63n - 1n;

export const isInt64 = (value: bigint): boolean => value >= INT64_MIN && value <= INT64_MAX;

/**
 * ¿Todo lo que puede llegar a cobrar una compra cuadrada (lo del extracto, el saldo con su interés estimado por encima y
 * la comisión) cabe en lo que se guarda? Una compra sin ajuste siempre da true.
 */
export function adjustmentFits(purchase: CardPurchase): boolean {
  const a = purchase.adjustment;
  if (!a) return true;
  const estimated = (a.balance.amount * BigInt(purchase.monthlyRatePpm) * BigInt(a.remaining)) / 1_000_000n;
  return a.capital.amount + a.interest.amount + a.balance.amount + estimated + purchase.commission.amount <= INT64_MAX;
}

/** Largos máximos de texto al ESCRIBIR: los mismos de los formularios y de la API. */
export const MAX_TEXT = { id: 100, name: 80, description: 160, category: 60 } as const;

/** Largo máximo de texto al IMPORTAR una copia: con margen para copias ya guardadas con textos más largos. */
export const MAX_IMPORT_TEXT = 2000;

/** Topes que garantizan que una copia hecha por la app se pueda recuperar. */
export const MAX_CREDIT_CARDS = 100;
export const MAX_CARD_PURCHASES = 5000;
/** Pagos de tarjeta (eventos) que una copia puede recuperar. */
export const MAX_CARD_PAYMENTS = 20_000;
/** Largo máximo del id de tarjeta o de compra: `cp-<compra>-liq` y `cf-<tarjeta>-AAAA-MM` deben caber en un id válido. */
export const MAX_CARD_ID = 80;
