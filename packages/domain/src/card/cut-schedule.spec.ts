import { cutBefore, cutOnOrAfter } from './billing-cycle';
import { cutSchedule, fixedCut } from './cut-schedule';
import { d } from './nu.fixtures';

const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('fixedCut: un solo día de corte, como siempre', () => {
  it('da los mismos cortes que las funciones de siempre', () => {
    const rule = fixedCut(5);
    for (const day of ['2026-01-04', '2026-01-05', '2026-01-06', '2026-02-28', '2026-12-31']) {
      expect(rule.cutForDue(d(day))).toEqual(cutBefore(d(day), 5));
      expect(rule.cutOnOrAfter(d(day))).toEqual(cutOnOrAfter(d(day), 5));
      expect(rule.previousCut(d(day))).toEqual(cutBefore(cutBefore(d(day), 5), 5));
    }
    expect(rule.cutDay).toBe(5);
  });
});

describe('cutSchedule: el corte cambió y lo ya cerrado se conserva', () => {
  // Corte 1 hasta el 13 de diciembre; desde el 14, corte 28. Paga el 15.
  const oneTo28 = cutSchedule(28, [{ until: d('2026-12-13'), cutDay: 1 }], 15);

  it('el extracto que ya cerró conserva su corte viejo', () => {
    expect(iso(oneTo28.cutForDue(d('2026-11-15')))).toBe('2026-11-01');
    expect(iso(oneTo28.cutForDue(d('2026-12-15')))).toBe('2026-12-01');
  });

  it('desde el cambio corta el día nuevo', () => {
    expect(iso(oneTo28.cutForDue(d('2027-01-15')))).toBe('2026-12-28');
    expect(iso(oneTo28.cutForDue(d('2027-02-15')))).toBe('2027-01-28');
  });

  it('el extracto anterior al de una fecha de pago es el de la fecha de pago anterior', () => {
    expect(iso(oneTo28.previousCut(d('2027-01-15')))).toBe('2026-12-01');
    expect(iso(oneTo28.previousCut(d('2027-02-15')))).toBe('2026-12-28');
    expect(iso(oneTo28.previousCut(d('2026-12-15')))).toBe('2026-11-01');
  });

  it('el primer corte en una fecha o después sale de los extractos, no del calendario', () => {
    expect(iso(oneTo28.cutOnOrAfter(d('2026-11-20')))).toBe('2026-12-01');
    expect(iso(oneTo28.cutOnOrAfter(d('2026-12-01')))).toBe('2026-12-01');
    expect(iso(oneTo28.cutOnOrAfter(d('2026-12-02')))).toBe('2026-12-28');
    expect(iso(oneTo28.cutOnOrAfter(d('2026-12-29')))).toBe('2027-01-28');
  });

  it('un corte nuevo antes de la fecha de pago del extracto ya cerrado no lo vuelve a cortar', () => {
    // Corte 1 hasta el 2 de diciembre; desde el 3, corte 5. El extracto del 15 de diciembre ya cerró el 1.
    const oneTo5 = cutSchedule(5, [{ until: d('2026-12-02'), cutDay: 1 }], 15);
    expect(iso(oneTo5.cutForDue(d('2026-12-15')))).toBe('2026-12-01');
    expect(iso(oneTo5.cutForDue(d('2027-01-15')))).toBe('2027-01-05');
    expect(iso(oneTo5.cutOnOrAfter(d('2026-12-02')))).toBe('2027-01-05');
    expect(iso(oneTo5.previousCut(d('2027-01-15')))).toBe('2026-12-01');
  });

  it('un corte nuevo que caería antes del cambio queda el día del cambio, nunca en el pasado', () => {
    // Corte 5 hasta el 2 de diciembre; desde el 3, corte 1: el 1 de diciembre ya pasó.
    const fiveTo1 = cutSchedule(1, [{ until: d('2026-12-02'), cutDay: 5 }], 15);
    expect(iso(fiveTo1.cutForDue(d('2026-11-15')))).toBe('2026-11-05');
    expect(iso(fiveTo1.cutForDue(d('2026-12-15')))).toBe('2026-12-03');
    expect(iso(fiveTo1.cutForDue(d('2027-01-15')))).toBe('2027-01-01');
    expect(iso(fiveTo1.previousCut(d('2027-01-15')))).toBe('2026-12-03');
  });

  it('con varios cambios, cada tramo usa su día', () => {
    const twice = cutSchedule(
      10,
      [
        { until: d('2026-12-13'), cutDay: 1 },
        { until: d('2027-02-10'), cutDay: 28 },
      ],
      15,
    );
    expect(iso(twice.cutForDue(d('2026-12-15')))).toBe('2026-12-01');
    expect(iso(twice.cutForDue(d('2027-01-15')))).toBe('2026-12-28');
    expect(iso(twice.cutForDue(d('2027-02-15')))).toBe('2027-01-28');
    expect(iso(twice.cutForDue(d('2027-03-15')))).toBe('2027-03-10');
    expect(twice.cutDay).toBe(10);
  });

  it('los cortes nunca retroceden y siempre quedan antes de su fecha de pago', () => {
    let previous = 0;
    for (let m = 0; m < 24; m++) {
      const due = new Date(Date.UTC(2026, 6 + m, 15));
      const cut = oneTo28.cutForDue(due).getTime();
      expect(cut).toBeGreaterThanOrEqual(previous);
      expect(cut).toBeLessThan(due.getTime());
      previous = cut;
    }
  });
});
