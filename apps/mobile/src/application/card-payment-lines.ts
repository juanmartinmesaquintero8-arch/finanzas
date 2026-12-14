import type { PaymentPreview } from '@finanzas/domain';
import type { CardPaymentPreview } from '@finanzas/ui';
import { isoDay } from './support';

/**
 * Las líneas del desglose que no son manejo: una por compra y la del adelanto. La compra que queda pagada muestra todo
 * su capital, porque ya no tiene pagos que adelantar; el adelanto y sus fechas son solo de las que siguen debiendo.
 * `owed`: lo que debe cada compra hoy, con su interés ya fijado y su comisión. Solo reordena lo que calculó el reparto.
 */
export function paymentLines(
  parts: PaymentPreview['purchases'],
  owed: ReadonlyMap<string, bigint>,
  names: ReadonlyMap<string, string>,
): Pick<CardPaymentPreview, 'purchases' | 'advance' | 'advanceDueDates'> {
  let advance = 0n;
  const dates = new Set<string>();
  const purchases = parts.map((p) => {
    const allCapital = p.capital.add(p.advanceCapital);
    // Pagada solo si no le queda nada: ni capital, ni interés ya fijado, ni comisión.
    const paidOff = allCapital.add(p.interest).add(p.commission).amount === owed.get(p.purchaseId);
    if (!paidOff) {
      advance += p.advanceCapital.amount;
      for (const date of p.advanceDueDates) dates.add(isoDay(date));
    }
    return {
      purchaseId: p.purchaseId,
      description: names.get(p.purchaseId) ?? '',
      commission: p.commission.amount.toString(),
      interest: p.interest.amount.toString(),
      capital: (paidOff ? allCapital : p.capital).amount.toString(),
      advanceCapital: (paidOff ? 0n : p.advanceCapital.amount).toString(),
      paidOff,
    };
  });
  return { purchases, advance: advance.toString(), advanceDueDates: [...dates].sort() };
}
