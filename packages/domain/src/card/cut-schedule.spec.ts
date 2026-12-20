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

describe('cutSchedule: día de pago a fin de mes (29, 30, 31)', () => {
  const period = (rule: ReturnType<typeof cutSchedule>, due: string) =>
    `${iso(new Date(rule.previousCut(d(due)).getTime() + 86_400_000))}..${iso(rule.cutForDue(d(due)))}`;

  it('pago 29, corte 28 a 1 el 1 de marzo: el extracto abierto empieza después del último corte viejo', () => {
    const rule = cutSchedule(1, [{ until: d('2026-02-28'), cutDay: 28 }], 29);
    expect(period(rule, '2026-03-29')).toBe('2026-03-01..2026-03-01');
    expect(period(rule, '2026-04-29')).toBe('2026-03-02..2026-04-01');
  });

  it('pago 31, corte 30 a 24 el 30 de mayo: el extracto abierto empieza el 1 de mayo', () => {
    const rule = cutSchedule(24, [{ until: d('2026-05-29'), cutDay: 30 }], 31);
    expect(period(rule, '2026-05-31')).toBe('2026-05-01..2026-05-30');
    expect(period(rule, '2026-06-30')).toBe('2026-05-31..2026-06-24');
  });

  it('pago 31, corte 29: antes del cambio el ciclo de una fecha es el del calendario de siempre, aunque ese corte no tenga fecha de pago propia', () => {
    // El 28 de febrero corta (29 ajustado) pero ninguna fecha de pago lo usa: la del 28 de febrero corta el 29 de enero.
    const rule = cutSchedule(7, [{ until: d('2026-05-27'), cutDay: 29 }], 31);
    expect(iso(rule.cutOnOrAfter(d('2026-02-10')))).toBe('2026-02-28');
    expect(iso(rule.cutOnOrAfter(d('2026-03-01')))).toBe('2026-03-29');
  });

  it('barrido: con pago 29 a 31 ningún periodo queda vacío ni empieza antes del último corte viejo, y lo ya cortado no cambia', () => {
    const DAY = 86_400_000;
    let checked = 0;
    for (const dueDay of [29, 30, 31]) {
      for (const oldCut of [1, 2, 15, 27, 28, 29, 30, 31]) {
        if (oldCut === dueDay) continue;
        const old = fixedCut(oldCut);
        for (const newCut of [1, 5, 24, 27, 28, 29, 30, 31]) {
          if (newCut === dueDay || newCut === oldCut) continue;
          for (let t = Date.UTC(2026, 0, 3); t < Date.UTC(2027, 0, 1); t += 7 * DAY) {
            const until = new Date(t);
            const rule = cutSchedule(newCut, [{ until, cutDay: oldCut }], dueDay);
            const lastOld = cutBefore(new Date(t + DAY), oldCut).getTime();
            // Lo que no se cumple se junta y se comprueba una vez por cambio: una comprobación por fecha son cientos de miles.
            const broken: string[] = [];
            for (let back = 0; back < 70; back += 3) {
              const day = new Date(t - back * DAY);
              const usual = cutOnOrAfter(day, oldCut);
              if (usual.getTime() <= t && rule.cutOnOrAfter(day).getTime() !== usual.getTime()) broken.push(`${iso(day)}: ya no corta el ${iso(usual)}`);
            }
            for (let m = 0; m < 16; m++) {
              const due = new Date(Date.UTC(2025, 10 + m, Math.min(dueDay, 28)));
              const dueDate = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), Math.min(dueDay, new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() + 1, 0)).getUTCDate())));
              const to = rule.cutForDue(dueDate).getTime();
              const from = rule.previousCut(dueDate).getTime();
              if (!(from < to)) broken.push(`${iso(dueDate)}: periodo vacío`);
              if (old.cutForDue(dueDate).getTime() <= until.getTime()) {
                if (from !== old.previousCut(dueDate).getTime() || to !== old.cutForDue(dueDate).getTime()) broken.push(`${iso(dueDate)}: cambió lo ya cortado`);
              } else if (to > until.getTime()) {
                if (!(from >= lastOld)) broken.push(`${iso(dueDate)}: empieza antes del último corte viejo`);
              }
              checked += 1;
            }
            expect(broken, `pago ${dueDay}, corte ${oldCut} a ${newCut} después del ${iso(until)}`).toEqual([]);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(70_000);
  }, 60_000);
});

describe('cutSchedule: dos cambios seguidos', () => {
  it('el extracto abierto no empieza tras un corte que el tramo de en medio nunca hizo', () => {
    // Pago 20: corte 27 hasta el 26 abr, corte 14 del 27 abr al 13 may, corte 30 desde el 14 may.
    const once = cutSchedule(14, [{ until: d('2026-04-26'), cutDay: 27 }], 20);
    const twice = cutSchedule(
      30,
      [
        { until: d('2026-04-26'), cutDay: 27 },
        { until: d('2026-05-13'), cutDay: 14 },
      ],
      20,
    );
    expect(iso(once.previousCut(d('2026-05-20')))).toBe('2026-03-27');
    expect(iso(twice.cutForDue(d('2026-05-20')))).toBe('2026-05-14');
    expect(iso(twice.previousCut(d('2026-05-20')))).toBe('2026-03-27');
  });

  it('después del primer cambio, el periodo sigue al corte del extracto anterior, no a un corte del calendario', () => {
    // Pago 31: corte 12 hasta el 11 abr, 24 del 12 al 18 abr, 30 desde el 19 abr. El extracto del 30 abr cortó el 19
    // (el 30 de marzo ya había pasado) y el 30 de abril no corta ningún extracto.
    const rule = cutSchedule(
      30,
      [
        { until: d('2026-04-11'), cutDay: 12 },
        { until: d('2026-04-18'), cutDay: 24 },
      ],
      31,
    );
    expect(iso(rule.cutForDue(d('2026-04-30')))).toBe('2026-04-19');
    expect(iso(rule.cutForDue(d('2026-05-31')))).toBe('2026-05-30');
    expect(iso(rule.previousCut(d('2026-05-31')))).toBe('2026-04-19');
  });
});
