import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixedRandom, randomCardScenario } from './card-scenarios.fixtures';
import { figuresDigest, FrozenPayment, thaw } from './stored-payments.fixtures';

/**
 * 60 tarjetas al azar con 234 pagos guardados con el reparto anterior a «abonar como el banco» (el adelanto iba a las
 * cuotas siguientes, sin `EXTRA`). Cada pago conserva su reparto: las cifras que se calculan con ellos tienen que ser
 * exactamente las de entonces, guardadas como huella en `__fixtures__/stored-payments.json`.
 */
const scenarios: { seed: number; payments: FrozenPayment[]; digest: string }[] = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'stored-payments.json'), 'utf8'),
);

describe('los pagos ya guardados no cambian de significado', () => {
  it('hay pagos de todo tipo en la muestra', () => {
    const all = scenarios.flatMap((s) => s.payments);
    expect(all.length).toBe(234);
    expect(all.some((p) => p.allocations.some((a) => a[0] === 'I'))).toBe(true);
  });

  it.each(scenarios.map((s) => [s.seed, s] as const))('tarjeta %i: mismas cifras que con el reparto con que se guardaron', (_, s) => {
    const { card, purchases } = randomCardScenario(fixedRandom(BigInt(s.seed)));
    expect(figuresDigest(card, purchases, s.payments.map((p) => thaw(p, card.id)))).toBe(s.digest);
  });
});
