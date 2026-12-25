import { commissionOwed } from './commission';
import { avance, payC } from './nu.fixtures';

describe('commissionOwed', () => {
  it('debe 5.000 sin pagos; 3.000 tras pagar 2.000; 0 si se registró con cuotas pagadas; falla si se paga de más', () => {
    const av = avance();
    expect(commissionOwed(av, []).amount).toBe(5_000n);
    expect(commissionOwed(av, [payC(2_000)]).amount).toBe(3_000n);
    expect(commissionOwed(avance({ paidInstallments: 2 }), []).amount).toBe(0n);
    expect(() => commissionOwed(av, [payC(6_000)])).toThrow('El pago supera la comisión de la compra');
    expect(() => commissionOwed(avance({ paidInstallments: 2 }), [payC(1)])).toThrow('El pago supera la comisión de la compra');
  });

  it('falla si se pagó comisión a una compra que no la tiene', () => {
    expect(() => commissionOwed(avance({ commission: undefined }), [payC(1)])).toThrow('El pago supera la comisión de la compra');
  });

  it('ignora pagos de otras compras y de otras tarjetas', () => {
    const av = avance();
    expect(commissionOwed(av, [payC(2_000, 1, 'otra')]).amount).toBe(5_000n);
    expect(commissionOwed(av, [{ ...payC(2_000), cardId: 'c2' }]).amount).toBe(5_000n);
  });
});
