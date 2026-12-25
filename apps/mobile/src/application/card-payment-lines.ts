import type { PaymentPreview } from '@finanzas/domain';
import type { CardPaymentPreview } from '@finanzas/ui';
import { isoDay } from './support';

/**
 * Las líneas del desglose que no son manejo: una por compra, con lo que se debía, lo del pago siguiente (con sus fechas)
 * y lo que baja sus cuotas siguientes. La compra que queda pagada muestra todo su capital junto, porque ya no tiene
 * cuotas que adelantar ni bajar. `owed`: lo que debe cada compra hoy, con su interés ya fijado y su comisión.
 * Solo reordena lo que calculó el reparto.
 */
export function paymentLines(
  parts: PaymentPreview['purchases'],
  owed: ReadonlyMap<string, bigint>,
  names: ReadonlyMap<string, string>,
): Pick<CardPaymentPreview, 'purchases'> {
  const purchases = parts.map((p) => {
    const allCapital = p.capital.add(p.advanceCapital).add(p.extra);
    // Pagada solo si no le queda nada: ni capital, ni interés ya fijado, ni comisión.
    const paidOff = allCapital.add(p.interest).add(p.commission).amount === owed.get(p.purchaseId);
    return {
      purchaseId: p.purchaseId,
      description: names.get(p.purchaseId) ?? '',
      commission: p.commission.amount.toString(),
      interest: p.interest.amount.toString(),
      capital: (paidOff ? allCapital : p.capital).amount.toString(),
      advanceCapital: (paidOff ? 0n : p.advanceCapital.amount).toString(),
      advanceDueDates: paidOff ? [] : [...new Set(p.advanceDueDates.map(isoDay))].sort(),
      extra: (paidOff ? 0n : p.extra.amount).toString(),
      lowered: paidOff || !p.lowered ? null : { count: p.lowered.count, amount: p.lowered.amount.amount.toString() },
      paidOff,
    };
  });
  return { purchases };
}
