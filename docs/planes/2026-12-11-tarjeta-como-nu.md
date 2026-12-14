# Tarjeta como el extracto — Plan de implementación

**Goal:** Que la tarjeta se lea como el extracto de Nu. Cada compra muestra su cuota solo de capital. Hay un resumen de la tarjeta con pago mínimo y pago total. Pagar tiene tres opciones y la plata de más es un adelanto de las próximas cuotas, sin preguntas. Los avances tienen una comisión que se cobra con la primera cuota.

**Architecture:** El cálculo de capital e interés (`packages/domain/src/card`) no cambia.
- La compra gana un campo `commission`.
- El reparto gana la parte `COMMISSION`.
- La plata de más deja de producir `EXTRA`: se reparte como partes `INSTALLMENT` de solo capital sobre cuotas aún no facturadas, por fecha de vencimiento.
- `EXTRA`, `ExtraMode`, `applyExtra`, `shortenCapitals` y `lowerCapitals` se quedan intactos, para seguir leyendo igual los pagos ya guardados.
- Una función pura nueva, `cardStatement`, arma el resumen.
- Guardado: el almacén del teléfono (IndexedDB) **no sube de versión**. La copia de seguridad pasa a v6.

**Tech Stack:** TypeScript strict, pnpm 9 workspaces, Vitest 3 (domain, ui, mobile con fake-indexeddb), Playwright 1.64 (e2e de mobile), Next 15 export estático, `idb` 8.

**Spec:** `docs/diseno/2026-12-11-tarjeta-como-nu.md`. Se apoya en el diseño anterior `docs/diseno/2026-11-10-pagos-tarjeta-y-corte.md`, que es lo que el código hace hoy.

## Global Constraints

- Dinero siempre como `bigint` en unidades mínimas (`Money`); nunca `number` ni `float` para montos.
- `packages/domain` no importa nada de React, Next, `idb` ni Node I/O.
- Ningún dato guardado se transforma ni se pierde: tarjetas, compras, pagos y movimientos. Una compra sin `commission` vale 0. Los pagos guardados con `EXTRA` + `SHORTEN`/`LOWER` dan el mismo resultado que hoy.
- Que cambie lo que se debe en total, o la fecha de alguna cuota de una compra existente, cuenta como fracaso.
- Las copias v1 a v5 se siguen recuperando, con su validación de sumas.
- `DB_VERSION` se queda en `3`.
- `BACKUP_VERSION` pasa de `5` a `6`.
- Comisión: opcional, ≥ 0 y ≤ monto de la compra; vale 0 si no se da. Se cobra completa en la primera fecha de pago, junto con la cuota 1. No genera interés. Si la compra se registró con cuotas pagadas > 0, se da por pagada.
- Comisión en formulario: valor sugerido `5000` ($5.000) al marcar "Es un avance".
- Movimiento de la comisión: categoría `"Intereses y manejo"`, descripción `"<compra> (comisión)"`.
- Orden del reparto:
  1. Lo vencido.
  2. Lo del periodo.
  3. Las comisiones aún no facturadas (de la compra más antigua a la más nueva).
  4. El adelanto, por `dueDate`, luego compra más antigua, luego id, luego número de cuota.
  - En la misma fecha: manejo → comisión → interés → capital.
- Pago mínimo = Σ `cardDue`. Pago total = `maxPayment`, que incluye las comisiones no facturadas. Nunca se puede pagar más que el pago total.
- Conventional Commits en español: `feat(tarjetas): …`, `test(tarjetas): …`, `fix(…)`.
- TDD rojo → verde: escribir la prueba, verla fallar en la terminal, implementar, verla pasar.
- Textos de interfaz y documentación en español; código en inglés.
- Archivos siempre en UTF-8 y con saltos de línea LF.
- Comandos útiles:
  - Domain: `pnpm --filter @finanzas/domain test <ruta>`
  - Mobile: `pnpm --filter @finanzas/mobile test <ruta>`
  - UI: `pnpm --filter @finanzas/ui test <ruta>`
  - Mobile resuelve `@finanzas/domain` desde `dist` para el chequeo de tipos y el build: correr antes `pnpm --filter @finanzas/domain build`.

## Review Focus

Estos son los casos que más pueden fallarle al dueño y que las pruebas normales no cubrirían. Cada uno tiene su prueba en la tarea indicada.

1. **Plata de más mayor que las cuotas del mes siguiente, con varias compras.**
   - Dos compras, 1.030.000 pagados; el adelanto se reparte así:
     - 18 ene: avance #2 125.000, televisor #2 300.000.
     - 18 feb: avance #3 125.000, televisor #3 50.000.
   - Ninguna cambia de fecha ni de número de cuotas.
   - El 1 de febrero el pago mínimo es 250.000.
   - Prueba en la Tarea 1.4.
2. **Adelanto pagado y luego "Deshacer último pago de la tarjeta".**
   - Se borran los movimientos.
   - Pago mínimo y pago total vuelven a 130.000 y 1.005.000.
   - Prueba en la Tarea 1.8.
3. **Pagos viejos guardados con `EXTRA` + `SHORTEN`/`LOWER` y una compra elegida.**
   - Se siguen leyendo igual: 9 cuotas con `SHORTEN`; con `LOWER`, `[100.000, 72.728 ×3, 72.727 ×8]`.
   - Un pago nuevo encima adelanta sin tocar esas cuotas.
   - Prueba en la Tarea 1.4.
4. **Avance con comisión registrado con cuotas ya pagadas (`paidInstallments` = 2).**
   - No aparece comisión en lo debido, en el pago total, en el Saldo Real ni en los movimientos.
   - Pruebas en las Tareas 1.3 y 1.7.
5. **Tarjeta sin día de corte.**
   - La comisión entra en el pago mínimo solo cuando la cuota 1 entra al periodo (el 20 nov, no el 4 nov).
   - El resumen no tiene "Periodo".
   - Pruebas en las Tareas 1.3 y 1.5.

---

## Rama 1: `feat/tarjeta-comision-adelanto`

Contenido: dominio, reparto, compromisos del Saldo Real, guardado y copia de seguridad v6.

### Task 1.1: Comisión en la compra

**Files**
- Modify: `packages/domain/src/card/card-purchase.ts`
- Test: `packages/domain/src/card/card-purchase.spec.ts`

**Interfaces**
- Produces:
  - `CardPurchaseProps.commission?: Money`
  - `CardPurchase.commission: Money`: siempre presente; `Money.zero(amount.currency)` si no se dio.
  - `toProps()` incluye `commission`.

- [ ] **Escribir las pruebas que fallan** (`describe('comisión')`):

```ts
it('por defecto vale 0 en la moneda de la compra', () => {
  expect(make().commission.amount).toBe(0n);
});
it('acepta 5.000 y hasta el monto; rechaza negativa o mayor que el monto', () => {
  expect(make({ commission: cop(5_000) }).commission.amount).toBe(5_000n);
  expect(make({ amount: 1_000, commission: cop(1_000) }).commission.amount).toBe(1_000n);
  expect(() => make({ commission: cop(-1) })).toThrow('La comisión no puede ser negativa');
  expect(() => make({ amount: 1_000, commission: cop(1_001) })).toThrow('La comisión no puede ser mayor que el monto de la compra');
});
it('se conserva en markPaid, undoLastPayment, close y toProps (no se pierde al guardar)', () => {
  const p = make({ commission: cop(5_000) });
  expect(p.markPaid(1).commission.amount).toBe(5_000n);
  expect(p.markPaid(1).undoLastPayment().commission.amount).toBe(5_000n);
  expect(p.close(d('2026-03-01')).commission.amount).toBe(5_000n);
  expect(CardPurchase.create(p.toProps()).commission.amount).toBe(5_000n);
});
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/domain test src/card/card-purchase.spec.ts`. Esperado: error de tipos o `commission` undefined.
- [ ] **Implementar.** Agregar `readonly commission: Money` como último parámetro del constructor. En `create`:
  - Si no viene, `Money.zero(props.amount.currency)`.
  - `assertDomain(!commission.isNegative(), 'La comisión no puede ser negativa')`
  - `assertDomain(!commission.greaterThan(props.amount), 'La comisión no puede ser mayor que el monto de la compra')`
  - `toProps()` devuelve `commission`.
- [ ] **Correr y ver que pasan**, más toda la suite de domain: `pnpm --filter @finanzas/domain test`.
- [ ] **Commit:** `feat(tarjetas): la compra puede tener comisión, de 0 hasta su monto`

### Task 1.2: Parte `COMMISSION` del pago y lo que falta de la comisión

**Files**
- Modify: `packages/domain/src/card/card-payment.ts`
- Modify: `packages/domain/src/card/purchase-schedule.ts`
- Create: `packages/domain/src/card/commission.ts`
- Modify: `packages/domain/src/card/index.ts`
- Test: `packages/domain/src/card/card-payment.spec.ts`
- Test: `packages/domain/src/card/purchase-schedule.spec.ts`
- Create test: `packages/domain/src/card/commission.spec.ts`

**Interfaces**
- Produces:

```ts
// card-payment.ts
export type Allocation =
  | { kind: 'INSTALLMENT'; purchaseId: string; number: number; interest: Money; capital: Money }
  | { kind: 'EXTRA'; purchaseId: string; capital: Money }        // solo pagos viejos
  | { kind: 'COMMISSION'; purchaseId: string; amount: Money }
  | { kind: 'FEE'; month: YearMonth; amount: Money };

// commission.ts
/** Lo que falta de la comisión. 0 si la compra se registró con cuotas ya pagadas o está cerrada.
 *  Falla si lo pagado supera la comisión. */
export function commissionOwed(purchase: CardPurchase, payments: readonly CardPayment[]): Money;
```

- Puntos del código que deben reconocer `COMMISSION`:
  - `allocationAmount`: devuelve `a.amount`.
  - `assertAllocation`: exige monto positivo.
  - El bucle de `computeSchedule`: `if (a.kind === 'FEE' || a.kind === 'COMMISSION' || a.purchaseId !== purchase.id) continue;`. Hoy caería en `rows[a.number - 1]` y fallaría.
  - El filtro `own` de `computeSchedule` se queda con `a.kind !== 'FEE'`, para que la validación "compra cerrada" también rechace una comisión pagada a una compra cerrada.

- [ ] **Escribir las pruebas que fallan:**

```ts
// card-payment.spec.ts
it('COMMISSION suma al total y no puede ir en cero', () => {
  const p = createCardPayment({ ...base, total: cop(130_000), allocations: [
    { kind: 'COMMISSION', purchaseId: 'av', amount: cop(5_000) },
    { kind: 'INSTALLMENT', purchaseId: 'av', number: 1, interest: cop(0), capital: cop(125_000) }] });
  expect(allocationAmount(p.allocations[0]!).amount).toBe(5_000n);
  expect(() => createCardPayment({ ...base, total: cop(0), allocations: [{ kind: 'COMMISSION', purchaseId: 'av', amount: cop(0) }] })).toThrow();
});
// purchase-schedule.spec.ts
it('una parte COMMISSION no cambia las cuotas de la compra', () => {
  const withC = pay(1, d('2026-02-15'), [{ kind: 'COMMISSION', purchaseId: 'p1', amount: cop(5_000) }, inst(1, 24_000, 100_000)]);
  const without = pay(1, d('2026-02-15'), [inst(1, 24_000, 100_000)]);
  expect(computeSchedule(make({ commission: cop(5_000) }), [withC])).toEqual(computeSchedule(make({ commission: cop(5_000) }), [without]));
});
// commission.spec.ts
it('debe 5.000 sin pagos; 3.000 tras pagar 2.000; 0 si se registró con cuotas pagadas; falla si se paga de más', () => {
  const av = avance();                                    // 1.000.000 a 8, comisión 5.000
  expect(commissionOwed(av, []).amount).toBe(5_000n);
  expect(commissionOwed(av, [payC(2_000)]).amount).toBe(3_000n);
  expect(commissionOwed(avance({ paidInstallments: 2 }), []).amount).toBe(0n);
  expect(() => commissionOwed(av, [payC(6_000)])).toThrow('El pago supera la comisión de la compra');
  expect(() => commissionOwed(avance({ paidInstallments: 2 }), [payC(1)])).toThrow('El pago supera la comisión de la compra');
});
```

  Fixtures de `commission.spec.ts`, reutilizables en 1.3 a 1.5:

```ts
const nu = (o = {}) => CreditCard.create({ id: 'c1', name: 'Credito nu', dueDay: 18, cutDay: 28, paymentAccountId: 'a1', fee: { kind: 'NONE' }, feeStartMonth: '2026-10', ...o });
const avance = (o = {}) => CardPurchase.create({ id: 'av', cardId: 'c1', description: 'Avance a cuenta', amount: cop(1_000_000), installments: 8, purchaseDate: d('2026-11-03'), firstDueDate: d('2026-12-18'), monthlyRatePpm: 0, paidInstallments: 0, commission: cop(5_000), ...o });
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/domain test src/card/commission.spec.ts src/card/card-payment.spec.ts src/card/purchase-schedule.spec.ts`
- [ ] **Implementar** según las interfaces. `commissionOwed` suma las partes `COMMISSION` de esa compra en pagos de su tarjeta. El tope es `purchase.paidInstallments > 0 || purchase.isClosed ? 0 : purchase.commission`; si lo pagado lo supera, `assertDomain` con el mensaje de arriba. Exportar `commissionOwed` en `index.ts`.
- [ ] **Correr y ver que pasan** (toda la suite de domain).
- [ ] **Commit:** `feat(tarjetas): parte del pago para la comisión y cuánto falta de ella`

### Task 1.3: Lo debido, pago total y compromisos con comisión

**Files**
- Modify: `packages/domain/src/card/card-due.ts`
- Modify: `packages/domain/src/card/card-commitments.ts`
- Test: `packages/domain/src/card/card-due.spec.ts`
- Test: `packages/domain/src/card/card-commitments.spec.ts`
- Test: `packages/domain/src/card/commission.spec.ts`

**Interfaces**
- Produces:

```ts
export interface DueItem { kind: 'FEE' | 'COMMISSION' | 'INTEREST' | 'CAPITAL'; purchaseId?: string; number?: number; month?: YearMonth; dueDate: Date; amount: Money; overdue: boolean }
const KIND_RANK = { FEE: 0, COMMISSION: 1, INTEREST: 2, CAPITAL: 3 };
export interface PurchaseBalance {
  purchase: CardPurchase; schedule: ScheduledInstallment[]; pendingCapital: Money; extraCapacity: Money;
  /** Comisión que falta, facturada o no. */
  commissionOwed: Money;
  /** La parte de commissionOwed que aún no entra en `cardDue`. */
  unbilledCommission: Money;
}
// maxPayment = Σ cardDue + Σ unbilledCommission + Σ extraCapacity
```

- Regla de "facturada": la comisión entra en `cardDue` (vencida o del periodo) si `row1.cutDate < today && purchase.firstDueDate <= nextPaymentDate(on, dueDay)`, con `row1` = la fila `number === 1` del `purchaseSchedule`. Va con `dueDate = firstDueDate`, `overdue = firstDueDate < today` y sin `number`. Si no está facturada, va en `unbilledCommission`.
- Compromisos (`cardCommitmentsWithPayments` y `cardCommitments`, por igual): por cada compra abierta con comisión pendiente > 0 y `firstDueDate ≤ to`, agregar `{ scheduledExpenseId: purchase.id, kind: 'CARD_INSTALLMENT', description: `${purchase.description} (comisión)`, date: clamp(firstDueDate), amount }`. Se agrega **antes** de las cuotas de esa compra: el orden estable deja la comisión antes de la cuota 1. En `cardCommitments` (sin pagos) el monto es `purchase.commission` si `paidInstallments === 0`. `cardCommitmentsWithPayments` llama a `commissionOwed` para **toda** compra abierta, para que la validación de la copia detecte comisiones pagadas de más.

- [ ] **Escribir las pruebas que fallan** (tarjeta `nu`, compra `avance`):

```ts
it('antes del corte: nada en el pago mínimo; pago total 1.005.000 (como "Por pagar" de Nu)', () => {
  expect(cardDue(nu(), [avance()], [], d('2026-11-10'))).toEqual([]);
  expect(maxPayment(nu(), [avance()], [], d('2026-11-10')).amount).toBe(1_005_000n);
});
it('después del corte: comisión 5.000 y capital 125.000 del 18 dic, comisión antes que capital', () => {
  const due = cardDue(nu(), [avance()], [], d('2026-12-01'));
  expect(due.map((i) => [i.kind, i.amount.amount, i.dueDate])).toEqual([['COMMISSION', 5_000n, d('2026-12-18')], ['CAPITAL', 125_000n, d('2026-12-18')]]);
  expect(maxPayment(nu(), [avance()], [], d('2026-12-01')).amount).toBe(1_005_000n);
});
it('sin día de corte: entra cuando la cuota 1 entra al periodo (el 20 nov sí, el 4 nov no)', () => {
  const sinCorte = nu({ cutDay: undefined });
  expect(cardDue(sinCorte, [avance()], [], d('2026-11-04'))).toEqual([]);
  expect(cardDue(sinCorte, [avance()], [], d('2026-11-20')).reduce((a, i) => a + i.amount.amount, 0n)).toBe(130_000n);
  expect(maxPayment(sinCorte, [avance()], [], d('2026-11-04')).amount).toBe(1_005_000n);
});
it('registrada con 2 cuotas pagadas: sin comisión en lo debido, el pago total ni los compromisos', () => {
  const av = avance({ paidInstallments: 2 });
  expect(cardDue(nu(), [av], [], d('2027-01-05')).some((i) => i.kind === 'COMMISSION')).toBe(false);
  expect(maxPayment(nu(), [av], [], d('2027-01-05')).amount).toBe(750_000n);
  expect(cardCommitmentsWithPayments([nu()], [av], [], d('2026-11-10'), d('2027-12-31')).some((c) => c.description.endsWith('(comisión)'))).toBe(false);
});
it('Saldo Real: la comisión el 18 dic por 5.000, antes de la cuota 1/8', () => {
  const cs = cardCommitmentsWithPayments([nu()], [avance()], [], d('2026-11-10'), d('2026-12-31'));
  expect(cs.map((c) => [c.description, c.date, c.amount.amount])).toEqual([
    ['Avance a cuenta (comisión)', d('2026-12-18'), 5_000n], ['Avance a cuenta (cuota 1/8)', d('2026-12-18'), 125_000n]]);
});
// En card-due.spec: la prueba 'sin pagos es idéntico a cardCommitments' se amplía con una compra con comisión.
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/domain test src/card/card-due.spec.ts src/card/card-commitments.spec.ts src/card/commission.spec.ts`
- [ ] **Implementar** según las interfaces. `cardDebtWithPayments` no cambia: "Debes en total" sigue siendo solo capital.
- [ ] **Correr y ver que pasan** (toda la suite de domain).
- [ ] **Commit:** `feat(tarjetas): la comisión entra en lo debido, el pago total y el Saldo Real en su fecha`

### Task 1.4: Reparto con comisión y adelanto de cuotas (sin plata de más `EXTRA`)

**Files**
- Modify: `packages/domain/src/card/payment-allocation.ts`
- Test: `packages/domain/src/card/payment-allocation.spec.ts`. Se reescriben los `describe('allocatePayment: plata de más')` y la prueba de propiedades.

**Interfaces**
- Consumes:
  - `DueItem`, `PurchaseBalance` (1.3)
  - `Allocation` (1.2)
- Produces:

```ts
export interface AllocateOptions { purchases: readonly PurchaseBalance[] }   // se quita extraPurchaseId
export function allocatePayment(due: readonly DueItem[], amount: Money, options: AllocateOptions): Allocation[];
```

- Se borran `extraOrder` y el `assertDomain` de "La compra elegida no está en esta tarjeta.". Ya no se produce `EXTRA`.
- **Algoritmo (cuerpo no obvio):**

```ts
const max = Σ due + Σ purchases.unbilledCommission + Σ purchases.extraCapacity;   // mismo mensaje "El máximo que puedes pagar es $…"
// 1) due ordenado con compareDue (manejo, comisión, interés, capital por fecha). Claves: F:<mes>, C:<compra>, I:<compra>:<n>.
// 2) comisiones no facturadas: purchases con unbilledCommission > 0, por purchaseDate y luego id → suman en C:<compra>.
// 3) adelanto: el complemento exacto del alcance de installmentItems.
const targets = purchases.flatMap((b) => b.schedule
    .filter((r) => !(r.cutDate.getTime() < today && r.dueDate.getTime() <= until))   // no facturadas o fuera del periodo
    .map((r) => ({ b, r, capital: r.capitalDue.amount - r.capitalPaid.amount }))
    .filter((t) => t.capital > 0n))
  .sort((x, y) => x.r.dueDate.getTime() - y.r.dueDate.getTime()
    || x.b.purchase.purchaseDate.getTime() - y.b.purchase.purchaseDate.getTime()
    || x.b.purchase.id.localeCompare(y.b.purchase.id) || x.r.number - y.r.number);
for (const t of targets) { if (rest === 0n) break; part = take(t.capital); merge into I:<compra>:<n> as capital (interest 0) }
```

  `today` y `until` se derivan de `on`. Pasar `on: Date` en `AllocateOptions` si hace falta (`{ purchases, on }`); la Tarea 1.5 lo usa con la misma firma. Σ de la capacidad de `targets` = Σ `extraCapacity`, así que el tope no cambia.

- [ ] **Escribir las pruebas que fallan** y reescribir las que dependían de `EXTRA`:
  - Se borran:
    - 'va a la compra de mayor tasa…'
    - 'extraPurchaseId manda'
    - 'las compras de 0 % van al final…'
    - 'rechaza una compra elegida…'
  - En la prueba de propiedades se quitan `mode` y `EXTRA`, y se agrega:
    - `expect(after.length).toBe(before.get(p.id)!.length)`
    - `expect(r.capitalDue.amount).toBe(was!.capitalDue.amount)` (el plan no se recorta ni se recalcula)
    - comisión aleatoria en algunas compras, con Σ de las partes `COMMISSION` ≤ `commission`

```ts
it('misma fecha: manejo, comisión, interés, capital', () => {
  const c = card({ fee: { kind: 'FIXED_MONTHLY', amount: cop(26_000) } });
  expect(flat(allocate(c, [make({ commission: cop(5_000) })], [], d('2026-02-01'), 40_000))).toEqual([
    ['FEE', '2026-01', null, 26_000n], ['COMMISSION', 'p1', null, 5_000n], ['INSTALLMENT', 'p1', 1, 9_000n, 0n]]);
});
it('antes del corte: primero las comisiones no facturadas (la compra más antigua) y luego el adelanto', () => {
  const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: cop(2_000) });
  expect(flat(allocate(nu(), [avance(), tv], [], d('2026-11-10'), 10_000))).toEqual([
    ['COMMISSION', 'av', null, 5_000n], ['COMMISSION', 'tv', null, 2_000n], ['INSTALLMENT', 'av', 1, 0n, 3_000n]]);
});
it('REVIEW 1: la plata de más pasa del mes siguiente al otro, sin cambiar fechas ni número de cuotas', () => {
  const tv = avance({ id: 'tv', description: 'Televisor', amount: cop(900_000), installments: 3, purchaseDate: d('2026-11-05'), commission: undefined });
  const allocations = allocate(nu(), [avance(), tv], [], d('2026-12-01'), 1_030_000);
  expect(flat(allocations)).toEqual([
    ['COMMISSION', 'av', null, 5_000n], ['INSTALLMENT', 'av', 1, 0n, 125_000n], ['INSTALLMENT', 'tv', 1, 0n, 300_000n],
    ['INSTALLMENT', 'av', 2, 0n, 125_000n], ['INSTALLMENT', 'tv', 2, 0n, 300_000n],
    ['INSTALLMENT', 'av', 3, 0n, 125_000n], ['INSTALLMENT', 'tv', 3, 0n, 50_000n]]);
  const pays = [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(1_030_000), allocations, transactionIds: [] })];
  expect(computeSchedule(avance(), pays, 28).map((r) => r.dueDate)).toEqual(computeSchedule(avance(), [], 28).map((r) => r.dueDate));
  expect(computeSchedule(tv, pays, 28)).toHaveLength(3);
  expect(cardDue(nu(), [avance(), tv], pays, d('2027-01-05'))).toEqual([]);
  expect(cardDue(nu(), [avance(), tv], pays, d('2027-02-01')).reduce((a, i) => a + i.amount.amount, 0n)).toBe(250_000n);
});
it('el adelanto baja el interés del corte siguiente (2 % MV: 17.500 → 12.500)', () => {
  const av = avance({ monthlyRatePpm: 20_000 });
  const al = (amount: number) => [createCardPayment({ id: 'x', cardId: 'c1', seq: 1, paidOn: d('2026-12-01'), fromAccountId: 'a1', total: cop(amount),
    allocations: allocate(nu(), [av], [], d('2026-12-01'), amount), transactionIds: [] })];
  expect(computeSchedule(av, al(150_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(17_500n);
  expect(computeSchedule(av, al(400_000), 28, d('2027-01-05'))[1]!.interestDue.amount).toBe(12_500n);
});
it('REVIEW 3: pagos viejos EXTRA SHORTEN/LOWER se leen igual y un pago nuevo encima solo adelanta', () => {
  const old = (mode: ExtraMode) => createCardPayment({ id: 'old', cardId: 'c1', seq: 1, paidOn: d('2026-02-15'), fromAccountId: 'a1', total: cop(424_000), extraMode: mode,
    allocations: [inst(1, 24_000, 100_000), { kind: 'EXTRA', purchaseId: 'p1', capital: cop(300_000) }], transactionIds: [] });
  expect(computeSchedule(p1, [old('SHORTEN')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, ...Array(8).fill(100_000n)]);
  expect(computeSchedule(p1, [old('LOWER')]).map((r) => r.capitalDue.amount)).toEqual([100_000n, 72_728n, 72_728n, 72_728n, ...Array(8).fill(72_727n)]);
  const next = allocate(card(), [p1], [old('SHORTEN')], d('2026-03-01'), 316_000);   // 16.000 + 100.000 de la 2 y 200.000 de adelanto
  expect(flat(next)).toEqual([['INSTALLMENT', 'p1', 2, 16_000n, 100_000n], ['INSTALLMENT', 'p1', 3, 0n, 100_000n], ['INSTALLMENT', 'p1', 4, 0n, 100_000n]]);
  const both = [old('SHORTEN'), createCardPayment({ id: 'n', cardId: 'c1', seq: 2, paidOn: d('2026-03-01'), fromAccountId: 'a1', total: cop(316_000), allocations: next, transactionIds: [] })];
  expect(computeSchedule(p1, both).map((r) => [r.number, r.dueDate, r.capitalDue.amount])).toEqual(computeSchedule(p1, [old('SHORTEN')]).map((r) => [r.number, r.dueDate, r.capitalDue.amount]));
});
```

  `flat` necesita la rama `COMMISSION` → `['COMMISSION', a.purchaseId, null, a.amount.amount]`. `allocate` pierde el parámetro `extraPurchaseId`.

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/domain test src/card/payment-allocation.spec.ts`
- [ ] **Implementar** según el algoritmo. `paymentPreview` se adapta en 1.5; mientras tanto solo debe compilar, sin la opción `extraPurchaseId`.
- [ ] **Correr y ver que pasan** (toda la suite de domain).
- [ ] **Commit:** `feat(tarjetas): la plata de más adelanta las próximas cuotas de capital por fecha, sin preguntar`

### Task 1.5: Desglose del pago y resumen de la tarjeta (`cardStatement`)

**Files**
- Modify: `packages/domain/src/card/payment-allocation.ts`
- Modify: `packages/domain/src/card/purchase-schedule.ts`
- Create: `packages/domain/src/card/card-statement.ts`
- Modify: `packages/domain/src/card/index.ts`
- Test: `packages/domain/src/card/payment-allocation.spec.ts`
- Create test: `packages/domain/src/card/card-statement.spec.ts`

**Interfaces**
- Produces:

```ts
// purchase-schedule.ts
export interface ScheduledInstallment { /* …igual… */ capitalAdvanced: Money }  // capital pagado antes de su corte (fila aún no fijada)
// En el bucle de INSTALLMENT: if (a.number - 1 >= frozen) row.capitalAdvanced += a.capital.amount  (freezeThrough(paidOn) ya corrió)

// payment-allocation.ts
export interface PaymentPreview {
  allocations: Allocation[];
  fees: { month: YearMonth; amount: Money }[];
  purchases: { purchaseId: string; commission: Money; interest: Money; capital: Money; advanceCapital: Money }[];
  advance: Money;            // capital de cuotas que aún no están en lo debido
  advanceDueDates: Date[];   // vencimientos de las cuotas adelantadas, sin repetir y en orden
}
export function paymentPreview(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date, amount: Money): PaymentPreview;
// Se borran PaymentOutcome, outcomes y extraCapital.

// card-statement.ts
export interface CardStatement {
  dueDate: Date;                              // nextPaymentDate(on, card.dueDay)
  period: { from: Date; to: Date } | null;    // con cutDay: to = cutBefore(dueDate), from = cutBefore(to) + 1 día
  installments: Money; interest: Money; fees: Money; commissions: Money; advance: Money;
  minimumPayment: Money;                      // installments + interest + fees + commissions − advance  (= Σ cardDue)
  totalPayment: Money;                        // maxPayment
}
export function cardStatement(card: CreditCard, purchases: readonly CardPurchase[], payments: readonly CardPayment[], on: Date): CardStatement;
```

- Cómo se arma el resumen:
  - `interest`, `fees` y `commissions` = Σ de los `cardDue` de ese tipo.
  - `advance` = Σ `capitalAdvanced` de las filas de compras abiertas con `cutDate < today && today <= dueDate <= until` (del periodo, no vencidas).
  - `installments` = Σ `cardDue` CAPITAL + `advance`.
- En `paymentPreview`, una parte `INSTALLMENT` es adelanto si `(purchaseId, number)` no tiene un `DueItem` CAPITAL. Su capital va a `advanceCapital`, y su `dueDate` se toma del `schedule` del balance.

- [ ] **Escribir las pruebas que fallan:**

```ts
// payment-allocation.spec.ts (se reemplazan las tres pruebas de 'paymentPreview')
it('380.000 el 1 dic: 5.000 de comisión, 125.000 de capital y 250.000 de adelanto del 18 ene y 18 feb', () => {
  const pv = paymentPreview(nu(), [avance()], [], d('2026-12-01'), cop(380_000));
  expect(pv.purchases).toEqual([{ purchaseId: 'av', commission: cop(5_000), interest: cop(0), capital: cop(125_000), advanceCapital: cop(250_000) }]);
  expect(pv.advance.amount).toBe(250_000n);
  expect(pv.advanceDueDates).toEqual([d('2027-01-18'), d('2027-02-18')]);
});
it('sin plata de más no hay adelanto; el manejo va aparte', () => { /* advance 0, advanceDueDates [] */ });
// card-statement.spec.ts
it('Nu 1 dic: fecha límite 18 dic, periodo 29 oct – 28 nov, 125.000 + 20.000 + 5.000 = 150.000; total 1.025.000', () => {
  const s = cardStatement(nu(), [avance({ monthlyRatePpm: 20_000 })], [], d('2026-12-01'));
  expect(s.dueDate).toEqual(d('2026-12-18'));
  expect(s.period).toEqual({ from: d('2026-10-29'), to: d('2026-11-28') });
  expect([s.installments, s.interest, s.fees, s.commissions, s.advance, s.minimumPayment, s.totalPayment].map((m) => m.amount))
    .toEqual([125_000n, 20_000n, 0n, 5_000n, 0n, 150_000n, 1_025_000n]);
});
it('tras 400.000 el 1 dic, el 5 ene: cuotas 125.000, intereses 12.500, adelanto −125.000, mínimo 12.500', () => { /* … */ });
it('REVIEW 1: el 1 feb con dos compras: cuotas 425.000, adelanto 175.000, mínimo 250.000 = Σ cardDue', () => { /* mismo pago de 1.030.000 de 1.4 */ });
it('sin corte: period null', () => expect(cardStatement(nu({ cutDay: undefined }), [avance()], [], d('2026-11-20')).period).toBeNull());
it('propiedad: minimumPayment siempre es Σ cardDue', () => { /* bucle con el generador fijo de 1.4, comparar en cada paso */ });
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/domain test src/card/card-statement.spec.ts src/card/payment-allocation.spec.ts`
- [ ] **Implementar** según las interfaces. Exportar `cardStatement` y `CardStatement`.
- [ ] **Correr y ver que pasan** (toda la suite de domain).
- [ ] **Commit:** `feat(tarjetas): resumen de la tarjeta como el extracto y desglose con adelanto`

### Task 1.6: Guardado en el teléfono (sin subir la versión del almacén)

**Files**
- Modify: `apps/mobile/src/data/database.ts`
- Modify: `apps/mobile/src/data/mappers.ts`
- Modify: `apps/mobile/src/data/idb-ledger-store.ts` (`samePurchases`)
- Test: `apps/mobile/src/data/idb-cards.test.ts`
- Test: `apps/mobile/src/data/idb-card-payments.test.ts`

**Interfaces**
- Produces:
  - `StoredCardPurchase.commission?: string | null`: ausente o `null` = 0. Se escribe `null` cuando vale 0, igual que `dueDayAnchor`.
  - `StoredAllocation` gana `{ kind: 'COMMISSION'; purchaseId: string; amount: string }`.
  - `toStoredAllocation` y `toAllocation` manejan `COMMISSION` explícitamente; ya no hay `else` que caiga en `FEE`.
  - `samePurchases` también compara la comisión.
- Decisión: `DB_VERSION` se queda en `3`. No hay almacenes ni índices nuevos; solo un campo opcional y una variante nueva dentro de un arreglo existente. Esto ya se hizo antes, cuando `cutDay` llegó sin subir la versión.

- [ ] **Escribir las pruebas que fallan:**

```ts
it('guarda y recupera la comisión; sin comisión guarda null', async () => { /* commission 5.000 → stored.commission === '5000'; sin comisión → null */ });
it('una fila vieja sin el campo commission se lee con comisión 0', async () => { /* db.put fila sin commission → findById(...).commission.amount === 0n */ });
it('un pago con parte COMMISSION se guarda y se lee igual', async () => { /* round trip; allocations[0] toEqual COMMISSION 5.000 */ });
it('writeCardPaymentEvent responde "changed" si la comisión de una compra cambió entre el cálculo y la escritura', async () => { /* … */ });
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/mobile test src/data/idb-cards.test.ts src/data/idb-card-payments.test.ts`
- [ ] **Implementar:** en el mapper, `commission: row.commission ? Money.of(BigInt(row.commission), row.currency) : undefined`.
- [ ] **Correr y ver que pasan:** `pnpm --filter @finanzas/mobile test src/data`
- [ ] **Commit:** `feat(datos): la compra guarda su comisión y el pago su parte de comisión, sin cambiar la versión del almacén`

### Task 1.7: Servicio: compras con comisión

**Files**
- Modify: `apps/mobile/src/application/card-service.ts`
- Modify: `packages/ui/src/lib/types.ts`: solo `PurchaseInput.commission?: string`.
- Create test: `apps/mobile/src/application/card-commission.test.ts`

**Interfaces**
- Consumes:
  - `CardPurchase.commission` (1.1)
  - `cardCommitmentsWithPayments` (1.3)
- Produces:
  - `PurchaseInput.commission?: string` (pesos enteros).
  - Al crear: si no viene, comisión 0.
  - Al editar sin pagos: si no viene, se conserva la comisión actual; `'0'` la quita.
  - Con pagos o cuotas pagadas, cambiarla lanza `LOCKED_PURCHASE`, el mismo mensaje del monto.
  - `payInstallment` y `settle` (sistema anterior) lanzan `'Esta compra tiene comisión pendiente: págala con «Pagar tarjeta».'` si `commissionOwed > 0`.

- [ ] **Escribir las pruebas que fallan.** Tarjeta "Credito nu": `dueDay 18`, `cutDay 28`, sin tasa; `now` = 2026-11-03.

```ts
it('agrega un avance con comisión 5.000; Saldo Real lo resta el 18 dic', async () => {
  await s.cards.addPurchase({ cardId, description: 'Avance a cuenta', amount: '1000000', installments: 8, purchaseDate: '2026-11-03', firstDueDate: '2026-12-18', commission: '5000' });
  expect((await db.getAll('cardPurchases'))[0]!.commission).toBe('5000');
  const proj = await s.summary.projection(/* hasta 2026-12-31 */);
  expect(proj.commitments.find((c) => c.description === 'Avance a cuenta (comisión)')).toMatchObject({ date: '2026-12-18', amount: { amount: '5000' } });
});
it('comisión mayor que el monto: error en palabras simples', async () => { /* ok false, 'La comisión no puede ser mayor que el monto de la compra' */ });
it('REVIEW 4: con 2 cuotas ya pagadas, la comisión no se debe ni crea movimientos', async () => { /* addPurchase paidInstallments 2; shortcuts max 750000; ningún compromiso '(comisión)'; 0 movimientos */ });
it('editar sin pagos conserva la comisión si no se envía; con pagos, cambiarla se rechaza', async () => { /* … */ });
it('pagar cuota y liquidar del sistema anterior se rechazan si la compra debe comisión', async () => { /* … */ });
```

  El método de Saldo Real a usar es el mismo que ya usan los tests existentes de `summary-service`.

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/mobile test src/application/card-commission.test.ts`
- [ ] **Implementar:**
  - `buildPurchase` pasa `commission` (`parseMoney`).
  - `assertLockedFieldsUnchanged` compara la comisión cuando viene.
  - `updatePurchase` sin pagos conserva `existing.commission` si `input.commission === undefined`.
  - El tope de 64 bits de `buildPurchase` suma la comisión.
- [ ] **Correr y ver que pasan**, más toda la suite de mobile: `pnpm --filter @finanzas/mobile test`.
- [ ] **Commit:** `feat(tarjetas): registrar compras y avances con comisión`

### Task 1.8: Servicio: pagar con comisión y adelanto, sin preguntas

**Files**
- Modify: `apps/mobile/src/application/card-service.ts`
- Test: `apps/mobile/src/application/card-commission.test.ts`
- Modify tests:
  - `apps/mobile/src/application/card-payment-service.test.ts`
  - `apps/mobile/src/application/card-payment-screen.test.ts`
- Modify e2e: `apps/mobile/e2e/csp-offline.spec.ts` (paso 3)

**Interfaces**
- Consumes:
  - `paymentPreview(card, purchases, payments, on, amount)` (1.5)
  - `Allocation` (1.2)
- Produces: el contrato de vista `CardPaymentPreview` **no cambia en esta rama**. Se llena así:
  - `extraCapital` = adelanto.
  - `purchases[].extraCapital` = `advanceCapital`.
  - `needsMode: false`, `outcomes: []`, `extraTargets: []`, `extraPurchaseId: null`.
  - `paidOff`: todo el capital pendiente y toda la comisión pendiente quedan cubiertos.
- Otros cambios:
  - `planPayment` ya no pasa `extraPurchaseId`.
  - `payCard` **no** pasa `extraMode: input.mode`; si lo pasara, `createCardPayment` lanzaría "Solo se elige…".
  - `signatureOf` agrega `C:<compra>:<monto>`.
  - Movimientos por compra, en este orden: capital (+ adelanto), interés, comisión (`fitDescription(desc, ' (comisión)')`, `INTEREST_CATEGORY`); después el manejo.

- [ ] **Escribir las pruebas que fallan** (`now` = 2026-12-01T17:00Z):

```ts
it('atajos el 1 dic: lo de este mes 130.000 y todo 1.005.000', async () => {
  expect(await s.cards.paymentShortcuts(cardId, '2026-12-01')).toEqual({ ok: true, thisMonth: '130000', max: '1005000' });
});
it('paga 380.000 sin elegir nada: capital+adelanto 375.000 y comisión 5.000 en «Intereses y manejo»', async () => {
  await s.cards.payCard(cardId, { amount: '380000', paidOn: '2026-12-01', fromAccountId: accountId, paymentId: 'pg1', mode: 'LOWER' }); // mode se ignora
  const txs = (await db.getAll('transactions')).sort((a, b) => a.id.localeCompare(b.id));
  expect(txs.map((t) => [t.id, t.description, t.amount, t.category])).toEqual([
    ['pt-pg1-01', 'Avance a cuenta (pago de tarjeta)', '375000', null],
    ['pt-pg1-02', 'Avance a cuenta (comisión)', '5000', 'Intereses y manejo']]);
  expect((await db.getAll('cardPayments'))[0]!.extraMode).toBeNull();
});
it('el desglose muestra el adelanto sin pregunta', async () => { /* extraCapital '250000', needsMode false, outcomes [] */ });
it('REVIEW 2: adelanto y luego deshacer: vuelve 130.000 / 1.005.000 y no quedan movimientos', async () => { /* undoLastCardPayment → shortcuts iguales, transactions vacías */ });
it('el 5 ene, con 2 y 3 adelantadas, lo de este mes es 0 y el máximo 625.000', async () => { /* … */ });
```

- [ ] **Reescribir las pruebas que se rompen a propósito.** Pasan a sembrar un pago viejo directamente en `db.put('cardPayments', …)`, con `extraMode` y una parte `EXTRA`. Así se comprueba que la lista y los atajos lo siguen leyendo igual:
  - `card-payment-service.test.ts`:
    - 'plata de más terminando antes…' → 'un pago viejo con plata de más terminando antes se sigue leyendo igual'
    - 'plata de más bajando la cuota…' → ídem con `LOWER`
    - 'plata de más: el modo se pide si y solo si la hay' → 'el modo enviado se ignora y el pago se guarda sin modo'
  - `card-payment-screen.test.ts`:
    - 'plata de más: la compra sugerida…' → 'plata de más: es adelanto, sin destino ni opciones'
    - Se borra 'elegir otra compra cambia el destino…'.
    - 'terminar antes reduce las cuotas que se ven' → con pago viejo sembrado.
- [ ] **Ajustar el e2e, paso 3:** se cambian las líneas del `radiogroup` y del radio 'Terminar antes' por `await expect(page.getByRole('radiogroup')).toHaveCount(0);`.
- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/mobile test src/application/card-commission.test.ts src/application/card-payment-service.test.ts src/application/card-payment-screen.test.ts`
- [ ] **Implementar** según las interfaces.
- [ ] **Correr y ver que pasan:** `pnpm --filter @finanzas/mobile test`.
- [ ] **Commit:** `feat(tarjetas): pagar la tarjeta abona la comisión y adelanta cuotas sin preguntar`

### Task 1.9: Copia de seguridad v6

**Files**
- Modify: `apps/mobile/src/application/backup.ts`
- Create test: `apps/mobile/src/application/backup-v6.test.ts`
- Modify: `apps/mobile/src/application/backup-v4.test.ts` (línea 118: `file(6)` pasa a `file(7)`)

**Interfaces**
- Produces:
  - `BACKUP_VERSION = 6`.
  - `toPurchaseRow` agrega `commission: MoneyJSON | null` como **última** clave.
  - `toAllocationRow` maneja `COMMISSION` → `{ kind, purchaseId, amount }`.
  - `parsePurchase` lee `commission` si viene (`null`/ausente = 0).
  - `ALLOCATION_KINDS` incluye `'COMMISSION'`, aceptado solo si `version >= 6`. Se pasa `version` a `parseCardPayment` y `parseAllocation`; en v ≤ 5 es `invalidData`.
  - La suma `parts` incluye `COMMISSION`.

- [ ] **Escribir las pruebas que fallan.** Se parte del fixture de `backup-v5.test.ts`, con compra "Nevera" y comisión `cop('5000')`. El pago es de 55.000: `COMMISSION` 5.000 + `INSTALLMENT` 1 (24.000 de interés + 26.000 de capital). Los movimientos `pt-pago-1-01..03` son de 26.000, 24.000 y 5.000.

```ts
it('v6 con comisión y parte COMMISSION se recupera', () => { /* ok; cardPurchases[0].commission.amount 5000n; allocations[0].kind 'COMMISSION' */ });
it('exportar e importar conserva la comisión (ida y vuelta)', async () => { /* serializeBackup → parseBackup */ });
it('comisión mayor que el monto', () => expect(err(file({ cardPurchases: [purchase({ commission: cop('1200001') })] }))).toBe(`${prefix}la compra «Nevera» tiene datos que no son válidos.`));
it('reparto que no suma con comisión', () => { /* `${prefix}un pago de la tarjeta «Visa» tiene un reparto que no suma el total.` */ });
it('pagar más comisión de la que tiene la compra', () => { /* COMMISSION 6.000 con comisión 5.000 → `${prefix}un pago de la tarjeta «Visa» tiene datos que no son válidos.` */ });
it('una parte COMMISSION en una copia v5 no es válida', () => { /* versión 5 → `${prefix}un pago de la tarjeta «Visa» tiene datos que no son válidos.` */ });
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/mobile test src/application/backup-v6.test.ts`
- [ ] **Implementar.**
- [ ] **Correr y ver que pasan**, más todas las copias: `pnpm --filter @finanzas/mobile test src/application/backup`. Las pruebas de v1 a v5 siguen en verde sin cambios, salvo `file(6)` → `file(7)`.
- [ ] **Commit:** `feat(datos): copia de seguridad v6 con la comisión de las compras y de los pagos`

### Task 1.10: Verificación final de la rama 1

- [ ] `pnpm -r --workspace-concurrency=1 test`. Revisar el resultado **de cada paquete** (domain, ui, mobile, api, web), no solo la última línea.
- [ ] Chequeo de tipos:
  - `pnpm --filter @finanzas/domain build`
  - `pnpm --filter @finanzas/domain exec tsc --noEmit -p tsconfig.json`
  - `pnpm --filter @finanzas/ui typecheck`
  - `pnpm --filter @finanzas/mobile typecheck`
- [ ] E2E, porque el paso 3 cambió: `pnpm --filter @finanzas/domain build && pnpm --filter @finanzas/mobile e2e`.
- [ ] Pasar la revisión de código antes de unir a `main`.

---

## Rama 2: `feat/tarjeta-extracto`

Contenido: pantallas. Sale de `main` con la rama 1 ya unida.

### Task 2.1: Resumen de la tarjeta en pantalla

**Files**
- Modify: `packages/ui/src/lib/types.ts`
- Modify: `packages/ui/src/lib/cards.ts`
- Modify: `apps/mobile/src/application/card-service.ts`
- Modify: `packages/ui/src/components/CardsScreen.tsx`
- Modify: `packages/ui/src/components/CreditCards.module.css`
- Create test: `packages/ui/src/components/card-statement.test.tsx`
- Test: `apps/mobile/src/application/card-commission.test.ts`
- Modify: los fixtures `card()` de `packages/ui/src/components/*.test.tsx`, agregando `statement: null`.

**Interfaces**
- Consumes: `cardStatement` (1.5)
- Produces:

```ts
export interface CardStatementView {
  dueDate: string; period: { from: string; to: string } | null;
  installments: string; interest: string; fees: string; commissions: string; advance: string;
  minimumPayment: string; totalPayment: string;
}
// CardView.statement: CardStatementView | null   (null cuando !payable)
export interface StatementLine { label: string; amount: string; negative?: true }
export function statementLines(s: CardStatementView): StatementLine[];
// Orden: 'Cuotas del mes', 'Intereses', 'Cuota de manejo', 'Comisiones', 'Adelanto aplicado' (negative). Las líneas en 0 se omiten.
```

- Pantalla: dentro de la tarjeta, debajo de la cabecera, `<section aria-label={`Extracto de ${card.name}`}>` con un `<dl>`:
  - "Fecha límite 18 dic"
  - "Periodo 29 oct – 28 nov", solo si `period`
  - las líneas de `statementLines`
  - un separador
  - "Pago mínimo", "Pago total"
  - si `interest > 0`, la ayuda: "Los intereses son un estimado: el banco los calcula por días y pueden variar unos pesos."
- "Debes en total" y "Vencido $…" (en rojo) se quedan como están. Seguir los estilos de `CreditCards.module.css`.

- [ ] **Escribir las pruebas que fallan:**

```ts
it('statementLines: omite ceros y la suma con el adelanto negativo es el pago mínimo', () => {
  const s = { dueDate: '2027-02-18', period: null, installments: '425000', interest: '0', fees: '0', commissions: '0', advance: '175000', minimumPayment: '250000', totalPayment: '450000' };
  expect(statementLines(s)).toEqual([{ label: 'Cuotas del mes', amount: '425000' }, { label: 'Adelanto aplicado', amount: '175000', negative: true }]);
});
it('muestra el extracto de Credito nu', () => {
  render(/* CardsScreen con card({ name: 'Credito nu', cutDay: 28, statement: { dueDate: '2026-12-18', period: { from: '2026-10-29', to: '2026-11-28' }, installments: '125000', interest: '0', fees: '0', commissions: '5000', advance: '0', minimumPayment: '130000', totalPayment: '1005000' } }), today '2026-12-01' */);
  const ex = screen.getByRole('region', { name: 'Extracto de Credito nu' });
  for (const t of ['Fecha límite 18 dic', 'Periodo 29 oct – 28 nov', 'Cuotas del mes', '$125.000', 'Comisiones', '$5.000', 'Pago mínimo', '$130.000', 'Pago total', '$1.005.000']) expect(within(ex).getByText(t)).toBeInTheDocument();
  expect(within(ex).queryByText('Intereses')).toBeNull();
});
it('sin corte no hay periodo; sin statement no hay extracto ni botón de pagar', () => { /* … */ });
// mobile: list() trae statement con minimumPayment '130000' y totalPayment '1005000' el 1 dic; null si payable es false.
```

- [ ] **Correr y ver que fallan:**
  - `pnpm --filter @finanzas/ui test src/components/card-statement.test.tsx`
  - `pnpm --filter @finanzas/mobile test src/application/card-commission.test.ts`
- [ ] **Implementar.**
- [ ] **Correr y ver que pasan:** `pnpm --filter @finanzas/ui test && pnpm --filter @finanzas/mobile test`.
- [ ] **Commit:** `feat(tarjetas): la tarjeta muestra su extracto con pago mínimo y pago total`

### Task 2.2: Cuota de cada compra solo de capital

**Files**
- Modify: `apps/mobile/src/application/card-service.ts` (`toPurchaseView`, `purchaseFields`, `nextDue`)
- Modify: `packages/ui/src/lib/types.ts`
- Modify: `packages/ui/src/components/CardsScreen.tsx` (`statusOf`, `nextLine`)
- Tests:
  - `packages/ui/src/components/cards.test.tsx` y los fixtures `purchase()`, agregando `commission: '0'` y `commissionOwed: '0'`
  - `apps/mobile/src/application/card-payment-screen.test.ts`

**Interfaces**
- Produces:
  - `PurchaseView.commission: string`, `PurchaseView.commissionOwed: string`.
  - `next` = la primera fila con **capital** pendiente (`capitalDue − capitalPaid > 0`); `capital` = ese capital pendiente.
  - "Pagada por completo" solo si `next === null && commissionOwed === '0'`.
  - `CardView.next.amount` = Σ `next.capital` de esa fecha.
  - `statusOf` (línea meta):
    - `cuota ${n} de ${installmentCount} · ${money(capital)} el ${fecha}`
    - si está vencida: `Vencida el ${fecha}: ${money(capital)}`
    - si `commissionOwed > 0`, una segunda línea: `Comisión ${money} el ${fecha de la primera cuota}`.

- [ ] **Escribir las pruebas que fallan:**

```ts
it('la fila del avance dice "cuota 1 de 8 · $125.000 el 18 dic" y la comisión aparte', () => { /* next capital '125000', interest '20000' → no aparece 145.000 */ });
it('vencida: "Vencida el 18 dic: $125.000"', () => { /* today '2026-12-20' */ });
// mobile: después de adelantar 2 y 3, next es la cuota 4 de 8 con capital '125000' (no la 2 con capital 0)
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/ui test src/components/cards.test.tsx` y `pnpm --filter @finanzas/mobile test src/application/card-payment-screen.test.ts`
- [ ] **Implementar**, y actualizar los textos esperados de las pruebas existentes que mostraban capital + interés ("Próxima: $118.000…").
- [ ] **Correr y ver que pasan** (ui y mobile completas).
- [ ] **Commit:** `feat(tarjetas): cada compra muestra su cuota solo de capital, como el extracto`

### Task 2.3: Pagar tarjeta con tres opciones y sin preguntas

**Files**
- Modify: `packages/ui/src/lib/types.ts`
- Modify: `packages/ui/src/lib/cards.ts` (se borra `extraOutcome`; `monthAndYear` también si queda sin uso)
- Modify: `apps/mobile/src/application/card-service.ts` (`previewCardPayment`)
- Modify: `packages/ui/src/components/CardPaymentForm.tsx`
- Tests:
  - `packages/ui/src/components/card-payment.test.tsx`
  - `apps/mobile/src/application/card-payment-screen.test.ts`

**Interfaces**
- Produces:

```ts
export interface CardPaymentPreviewInput { amount: string; paidOn: string; fromAccountId: string }   // sin mode ni extraPurchaseId
export interface CardPaymentPreview {
  total: string; max: string;
  fees: { month: string; amount: string }[];
  purchases: { purchaseId: string; description: string; commission: string; interest: string; capital: string; advanceCapital: string; paidOff: boolean }[];
  advance: string; advanceDueDates: string[];
  pending: string; dueSoon: { amount: string; dueDate: string } | null; signature: string;
}
export function advanceLine(p: CardPaymentPreview, today: string): string | null;
// 1 fecha: '$250.000 quedan como adelanto del pago del 18 ene'
// 2 o más: '$250.000 quedan como adelanto de los pagos desde el 18 ene'
```

- Se borran `ExtraMode`, `CardPaymentOutcomeView`, `needsMode`, `outcomes`, `extraPurchaseId`, `extraTargets` y `extraCapital` de los tipos de ui.
- En el formulario:
  - Chips: `Pago mínimo $X` (solo si > 0), `Pago total $Y`, `Otro valor` (borra el monto y enfoca el campo). Los dos primeros llenan el monto; se puede corregir.
  - Se borran `Choice`, el `radiogroup`, el `ChipGroup` "¿A qué compra va la plata de más?" y `chooseTarget`.
  - Línea por compra: `${desc}: ${capital} de capital`, + `y ${interés} de intereses` si > 0, + `y ${comisión} de comisión` si > 0. Si `paidOff`, `. ${desc} queda pagada.`
  - `advanceLine` va debajo.
  - Se mantienen cuenta, fecha, firma, `paymentId` y "Corregir".

- [ ] **Escribir las pruebas que fallan:**

```ts
it('tres opciones: Pago mínimo y Pago total llenan el monto; Otro valor lo borra', async () => { /* chips con nombres 'Pago mínimo $130.000', 'Pago total $1.005.000', 'Otro valor' */ });
it('el desglose no pregunta nada y dice el adelanto en una línea', async () => {
  /* preview con advance '250000', advanceDueDates ['2027-01-18','2027-02-18'] */
  expect(screen.getByText('$250.000 quedan como adelanto de los pagos desde el 18 ene')).toBeInTheDocument();
  expect(screen.queryByRole('radiogroup')).toBeNull();
});
it('payCard se llama sin mode ni extraPurchaseId', async () => { /* expect(api.payCard).toHaveBeenCalledWith('c1', expect.not.objectContaining({ mode: expect.anything() })) */ });
// mobile: previewCardPayment el 1 dic por 380.000 → purchases[0] { capital '125000', commission '5000', advanceCapital '250000' }, advanceDueDates ['2027-01-18','2027-02-18']
```

- [ ] **Reescribir o borrar** las pruebas de `card-payment.test.tsx` y `card-payment-screen.test.ts` que esperaban 'Terminar antes', 'Bajar la cuota', 'Te sobran…' o `extraTargets`.
- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/ui test src/components/card-payment.test.tsx`
- [ ] **Implementar.**
- [ ] **Correr y ver que pasan:** ui y mobile completas, más `pnpm --filter @finanzas/ui typecheck`.
- [ ] **Commit:** `feat(tarjetas): Pagar tarjeta con pago mínimo, pago total u otro valor, y la plata de más como adelanto`

### Task 2.4: Formulario de compra con "Es un avance" y confirmación solo de capital

**Files**
- Modify: `packages/ui/src/components/PurchaseForm.tsx`
- Modify: `packages/ui/src/lib/cards.ts` (`PurchaseFormValues`, `validatePurchaseForm`, `purchaseSummary`)
- Modify: `packages/ui/src/lib/types.ts` (`PurchasePreview.commission: string`)
- Modify: `apps/mobile/src/application/card-service.ts` (`previewPurchase`)
- Tests:
  - `packages/ui/src/components/cards.test.tsx`
  - `packages/ui/src/lib/domain-helpers.test.ts` (o donde se prueba `purchaseSummary`)
  - `apps/mobile/src/application/card-commission.test.ts`

**Interfaces**
- Produces:
  - `PurchaseFormValues.isAdvance: boolean` y `commissionText: string`.
  - `validatePurchaseForm` devuelve `commission` solo si es avance. Comisión vacía → error `'Escribe la comisión del avance.'`. Comisión mayor que el monto → `'La comisión no puede ser mayor que el monto.'`.
  - `PurchasePreview.commission` = comisión pendiente (`'0'` si hay cuotas ya pagadas). `totalToPay` = pendiente + intereses + comisión.
  - Formulario:
    - Interruptor "Es un avance". Al marcarlo aparece "Comisión del avance", ya lleno con "5.000" y editable.
    - Al editar una compra con `commission > 0`, empieza marcado con su valor.
    - El formulario bloqueado envía `commission: purchase.commission`.
  - `purchaseSummary` (sin cuotas ya pagadas), con `q` = capital de las cuotas 2..n y `c1` = capital de la cuota 1:
    - `n === 1`: `Vas a pagar 1 cuota de ${c1} el ${d1}.`
    - todas iguales: `Vas a pagar ${n} cuotas de ${q}: la primera el ${d1} y la última el ${dn}.`
    - si no: `Vas a pagar ${n} cuotas: la primera de ${c1} el ${d1} y ${n-1} de ${q} hasta el ${dn}.`
    - luego, si hay comisión: ` Comisión: ${c} con la primera cuota.`
    - luego, si hay intereses: ` Intereses estimados: ${i}, se cobran aparte cada mes.`
    - al final: ` Total a pagar: ${t}.`
    - Las variantes "Te faltan…" usan el capital igual.
  - Las filas de la confirmación muestran `capital`, no `total`. Se borra la ayuda "La cuota baja cada mes…".

- [ ] **Escribir las pruebas que fallan:**

```ts
it('el avance de Nu: 8 × $125.000 y $5.000 en la primera fecha', () => {
  expect(purchaseSummary({ totalCount: 8, remainingCount: 8, installments: avanceRows /* 8 × capital '125000' del 2026-12-18 al 2027-07-18 */, totalInterest: '0', totalToPay: '1005000', commission: '5000' }, '2026-12-01'))
    .toBe('Vas a pagar 8 cuotas de $125.000: la primera el 18 dic y la última el 18 jul 2027. Comisión: $5.000 con la primera cuota. Total a pagar: $1.005.000.');
});
it('marcar "Es un avance" muestra "Comisión del avance" con 5.000 y lo envía', async () => { /* addPurchase llamado con commission '5000'; cambiarlo a 7.500 envía '7500' */ });
it('sin la casilla, la compra no lleva comisión', async () => { /* commission undefined */ });
// mobile: previewPurchase con commission '5000' → preview.commission '5000', totalToPay '1005000'
```

- [ ] **Correr y ver que fallan:** `pnpm --filter @finanzas/ui test src/components/cards.test.tsx`
- [ ] **Implementar**, y actualizar los textos esperados existentes de `purchaseSummary`.
- [ ] **Correr y ver que pasan** (ui y mobile).
- [ ] **Commit:** `feat(tarjetas): registrar un avance con su comisión y confirmar las cuotas solo de capital`

### Task 2.5: E2E del avance, pagar y deshacer en navegador real

**Files**
- Modify: `apps/mobile/e2e/csp-offline.spec.ts`

**Interfaces**
- Consumes: todas las pantallas de 2.1 a 2.4.

- [ ] **Actualizar el test existente de tarjetas:**
  - el texto de confirmación pasa a `Vas a pagar 12 cuotas de $100.000: la primera el 15 abr y la última el 15 mar 2027. Intereses estimados: $156.000, se cobran aparte cada mes. Total a pagar: $1.356.000.`
  - `'Lo de este mes $124.000'` pasa a `'Pago mínimo $124.000'`
- [ ] **Agregar el test** `'avance como en Nu: 8 cuotas de $125.000, comisión, adelanto y deshacer, sin violaciones de CSP'`:
  - Reloj fijo en `2026-11-03T12:00:00-05:00`.
  - Crear la tarjeta "Credito nu": día de pago 18, corte 28, sin intereses.
  - Agregar compra "Avance a cuenta", 1000000, Otro → 8, fecha 2026-11-03. Esperar Primera cuota `2026-12-18`.
  - Marcar "Es un avance"; esperar "Comisión del avance" con `5.000`.
  - Continuar y esperar el texto exacto de 2.4. Guardar.
  - Esperar "Pago total" `$1.005.000`. No debe haber "Pago mínimo" con monto mayor que 0.
  - Avanzar el reloj a `2026-12-01T12:00:00-05:00` y recargar. Esperar:
    - "Periodo 29 oct – 28 nov"
    - "Pago mínimo" `$130.000`
    - la fila `cuota 1 de 8 · $125.000 el 18 dic`
  - Pagar tarjeta. Esperar el chip `Pago mínimo $130.000`. Tocar `Otro valor`, escribir 380000 y Continuar.
  - Esperar `$250.000 quedan como adelanto de los pagos desde el 18 ene` y ningún `radiogroup`. Registrar y esperar `Pago registrado.`.
  - Esperar la fila `cuota 4 de 8 · $125.000 el 18 mar 2027`.
  - Deshacer último pago de la tarjeta → Sí, deshacer. Esperar otra vez "Pago mínimo" `$130.000`.
  - Al final, violaciones de CSP `[]` y consola sin errores.
- [ ] **Correr y ver que falla** primero contra un build sin los cambios, o con el texto esperado mal escrito para comprobar que la prueba sí revisa: `pnpm --filter @finanzas/domain build && pnpm --filter @finanzas/mobile e2e`.
- [ ] **Corregir lo que falle** y correr hasta que pase.
- [ ] **Commit:** `test(tarjetas): e2e del avance con comisión, adelanto y deshacer en navegador real`

### Task 2.6: Verificación final de la rama 2

- [ ] `pnpm -r --workspace-concurrency=1 test`. Revisar el resultado de **cada paquete**.
- [ ] Chequeo de tipos:
  - `pnpm --filter @finanzas/domain build`
  - `pnpm --filter @finanzas/domain exec tsc --noEmit -p tsconfig.json`
  - `pnpm --filter @finanzas/ui typecheck`
  - `pnpm --filter @finanzas/mobile typecheck`
- [ ] E2E completo: `pnpm --filter @finanzas/domain build && pnpm --filter @finanzas/mobile e2e`. Esto incluye `upgrade-v1` y `upgrade-v2`, que prueban que los datos viejos se conservan.
- [ ] Buscar restos de la plata de más vieja: ninguna coincidencia de `needsMode|extraTargets|extraOutcome|Terminar antes` en `packages/ui/src` ni en `apps/mobile/src`. Excepción: `ExtraMode`, `EXTRA`, `SHORTEN` y `LOWER` del dominio, el guardado y la copia, que se quedan para los pagos viejos.
- [ ] Pasar la revisión de código antes de unir a `main`.

### Archivos principales
- packages/domain/src/card/payment-allocation.ts
- packages/domain/src/card/card-due.ts
- packages/domain/src/card/purchase-schedule.ts
- apps/mobile/src/application/card-service.ts
- apps/mobile/src/application/backup.ts

## Anexo: decisiones de implementación

Revisé el diseño contra el código. Todo se puede construir, pero hay siete puntos donde el texto no alcanza o choca con lo que hay. Los dejé resueltos en el plan de una forma concreta; si el dueño quiere otra, hay que cambiarlo antes de empezar.

1. **"Pago mínimo = suma exacta de las cuatro líneas" (§6.2) no cuadra con la línea "Adelanto aplicado" (§6.3).** Con adelanto hay una quinta línea, que resta. El plan fija esta regla:
   - **Cuotas del mes** = capital vencido y del periodo que falta + lo adelantado de esas cuotas.
   - **Adelanto aplicado** = capital de las cuotas del periodo (las que no han vencido) que se pagó cuando esa cuota aún no estaba facturada el día del pago. Lo de meses ya pasados no se vuelve a mostrar.
   - Así, Cuotas + Intereses + Cuota de manejo + Comisiones − Adelanto = Pago mínimo exacto, que es lo mismo que suman las cuotas pendientes del mes (`cardDue`, el atajo de hoy).
2. **La confirmación de compra hoy muestra cada cuota con su interés** y dice "La cuota baja cada mes porque…". Eso contradice "cuota solo capital", y el caso 8 × $125.000 no se vería. El plan cambia ese texto a solo capital, con los intereses estimados en una frase aparte (tarea 2.4). Esto cambia el texto que espera el e2e actual ("La primera: $124.000…"). Confirmar con el dueño.
3. **No existe una "pantalla de ayuda".** La advertencia de que el interés puede diferir de Nu va como una línea de ayuda debajo del resumen de la tarjeta.
4. **Editar la comisión.** El plan la trata igual que el monto: se puede cambiar solo mientras ningún pago haya tocado la compra (ni cuotas pagadas ni compra cerrada).
   - Eso cumple "después queda fija": todo pago nuevo cubre primero la comisión.
   - Pero es más estricto que "mientras no se haya pagado nada de ella" en un caso: no se puede agregar una comisión a una compra vieja que ya tiene capital pagado.
5. **Sistema anterior (pagar por compra).**
   - "Pagar cuota" y "Liquidar" (`payInstallment`, `settle`) ya no aparecen en pantalla, pero existen en el servicio. Se bloquean si la compra debe comisión; si no, la comisión quedaría como pagada sin crear su movimiento.
   - "Deshacer último pago" de una compra sí aparece en pantalla. Si deja las cuotas pagadas en 0, la comisión vuelve a deberse. Es coherente con la regla "cuotas ya pagadas > 0 ⇒ comisión pagada".
6. **Nombres.** En el código, "bajar la cuota" se llama `LOWER`, no `REDUCE`. Y "otra compra elegida" no se guarda aparte: queda dentro del pago, en el `purchaseId` de la parte `EXTRA`. Por eso los pagos viejos se siguen leyendo igual sin hacer nada especial.
7. **Entre la rama 1 y la rama 2.**
   - En la rama 1 la pantalla de pago sigue igual por fuera: la pregunta desaparece sola (`needsMode` siempre falso) y el adelanto se ve sumado al capital en el desglose.
   - Todavía no se puede escribir una comisión desde la pantalla. La casilla "Es un avance" llega en la rama 2.
   - El paso 3 del e2e actual se ajusta en la rama 1.

---
