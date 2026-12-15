import { CreditCard } from './credit-card';

const base = {
  id: 'c1',
  name: 'Visa',
  dueDay: 15,
  paymentAccountId: 'bancolombia',
  fee: { kind: 'NONE' as const },
  feeStartMonth: '2026-11',
};

describe('CreditCard: día de corte', () => {
  it('es opcional', () => {
    expect(CreditCard.create(base).cutDay).toBeUndefined();
  });

  it('guarda el día de corte y lo devuelve en toProps', () => {
    const c = CreditCard.create({ ...base, cutDay: 5 });
    expect(c.cutDay).toBe(5);
    expect(c.toProps().cutDay).toBe(5);
    expect(CreditCard.create(c.toProps()).cutDay).toBe(5);
  });

  it.each([0, 32, -1, 1.5, Number.NaN])('rechaza %s con el mensaje de rango', (cutDay) => {
    expect(() => CreditCard.create({ ...base, cutDay })).toThrow('El día de corte va de 1 a 31.');
  });

  it('rechaza un corte igual al día de pago', () => {
    expect(() => CreditCard.create({ ...base, cutDay: 15 })).toThrow('El día de corte no puede ser el mismo día de pago.');
  });

  it('acepta los extremos 1 y 31', () => {
    expect(CreditCard.create({ ...base, cutDay: 1 }).cutDay).toBe(1);
    expect(CreditCard.create({ ...base, cutDay: 31 }).cutDay).toBe(31);
  });
});

describe('CreditCard: historial del día de corte', () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  const withCut = { ...base, cutDay: 28 };

  it('sin historial la regla es el día de corte de siempre', () => {
    expect(CreditCard.create(base).cuts).toBeUndefined();
    const c = CreditCard.create(withCut);
    expect(c.cutHistory).toEqual([]);
    expect(c.cuts?.cutDay).toBe(28);
    expect(c.cuts?.cutForDue(d('2027-01-15'))).toEqual(d('2026-12-28'));
  });

  it('guarda el historial, lo devuelve en toProps y lo usa en los cortes', () => {
    const c = CreditCard.create({ ...withCut, cutHistory: [{ until: d('2026-12-13'), cutDay: 1 }] });
    expect(c.cutHistory).toEqual([{ until: d('2026-12-13'), cutDay: 1 }]);
    expect(CreditCard.create(c.toProps()).cutHistory).toEqual(c.cutHistory);
    expect(c.cuts?.cutForDue(d('2026-12-15'))).toEqual(d('2026-12-01'));
    expect(c.cuts?.cutForDue(d('2027-01-15'))).toEqual(d('2026-12-28'));
  });

  it('guarda hasta 24 cambios; uno más se rechaza (al cambiar y al restaurar una copia)', () => {
    const history = Array.from({ length: 24 }, (_, i) => ({ until: new Date(Date.UTC(2026, i, 10)), cutDay: i % 2 === 0 ? 1 : 2 }));
    const full = CreditCard.create({ ...withCut, cutHistory: history });
    expect(full.cutHistory).toHaveLength(24);
    const TOO_MANY = 'Ya cambiaste el día de corte de esta tarjeta 24 veces: no se puede cambiar más.';
    expect(() => full.withCutDay(5, d('2028-06-01'))).toThrow(TOO_MANY);
    expect(() => CreditCard.create({ ...withCut, cutHistory: [...history, { until: d('2028-06-01'), cutDay: 3 }] })).toThrow(TOO_MANY);
  });

  it('rechaza un historial sin día de corte', () => {
    expect(() => CreditCard.create({ ...base, cutHistory: [{ until: d('2026-12-13'), cutDay: 1 }] })).toThrow(
      'Una tarjeta sin día de corte no tiene cortes anteriores.',
    );
  });

  it.each([0, 32, 1.5, Number.NaN])('rechaza un corte anterior de %s', (cutDay) => {
    expect(() => CreditCard.create({ ...withCut, cutHistory: [{ until: d('2026-12-13'), cutDay }] })).toThrow('El día de corte va de 1 a 31.');
  });

  it('rechaza un corte anterior igual al día de pago', () => {
    expect(() => CreditCard.create({ ...withCut, cutHistory: [{ until: d('2026-12-13'), cutDay: 15 }] })).toThrow(
      'Un día de corte anterior (15) no puede ser el día de pago.',
    );
  });

  it('rechaza fechas fuera de orden o inválidas', () => {
    const out = [
      { until: d('2026-12-13'), cutDay: 1 },
      { until: d('2026-12-13'), cutDay: 5 },
    ];
    expect(() => CreditCard.create({ ...withCut, cutHistory: out })).toThrow('Los cambios del día de corte deben ir en orden de fecha.');
    expect(() => CreditCard.create({ ...withCut, cutHistory: [{ until: new Date(Number.NaN), cutDay: 1 }] })).toThrow(
      'Los cambios del día de corte deben ir en orden de fecha.',
    );
    expect(() => CreditCard.create({ ...withCut, cutHistory: [{ until: new Date(Date.UTC(2026, 11, 13, 5)), cutDay: 1 }] })).toThrow(
      'Los cambios del día de corte deben ir en orden de fecha.',
    );
  });
});

describe('CreditCard.withCutDay: cambiar el corte sin tocar lo ya cortado', () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  const card = CreditCard.create({ ...base, cutDay: 1 });

  it('guarda el corte viejo hasta el día anterior al cambio', () => {
    const changed = card.withCutDay(28, d('2026-12-14'));
    expect(changed.cutDay).toBe(28);
    expect(changed.cutHistory).toEqual([{ until: d('2026-12-13'), cutDay: 1 }]);
  });

  it('el mismo día, otro cambio solo reemplaza el corte vigente', () => {
    const twice = card.withCutDay(28, d('2026-12-14')).withCutDay(20, d('2026-12-14'));
    expect(twice.cutDay).toBe(20);
    expect(twice.cutHistory).toEqual([{ until: d('2026-12-13'), cutDay: 1 }]);
  });

  it('el mismo día, volver al corte anterior borra el cambio', () => {
    const back = card.withCutDay(28, d('2026-12-14')).withCutDay(1, d('2026-12-14'));
    expect(back.cutDay).toBe(1);
    expect(back.cutHistory).toEqual([]);
  });

  it('cambios en días distintos se suman al historial', () => {
    const twice = card.withCutDay(28, d('2026-12-14')).withCutDay(10, d('2027-02-11'));
    expect(twice.cutHistory).toEqual([
      { until: d('2026-12-13'), cutDay: 1 },
      { until: d('2027-02-10'), cutDay: 28 },
    ]);
  });

  it('el mismo día de corte no cambia nada', () => {
    expect(card.withCutDay(1, d('2026-12-14'))).toBe(card);
  });

  it('no cambia un corte con fecha anterior al último cambio', () => {
    const changed = card.withCutDay(28, d('2026-12-14'));
    expect(() => changed.withCutDay(10, d('2026-12-10'))).toThrow('Los cambios del día de corte deben ir en orden de fecha.');
  });

  it('exige que la tarjeta ya tenga día de corte', () => {
    expect(() => CreditCard.create(base).withCutDay(5, d('2026-12-14'))).toThrow('La tarjeta no tiene día de corte.');
  });
});
