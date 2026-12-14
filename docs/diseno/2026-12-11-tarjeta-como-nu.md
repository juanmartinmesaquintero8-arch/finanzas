# Diseño: la tarjeta como el extracto del banco

## 1. Intención

El dueño pidió, el 2026-12-11, que la tarjeta de crédito en la app funcione como su banco (Nu), para que
los números de la app y los del extracto se puedan comparar a simple vista:

1. **Un solo pago a la tarjeta**, con tres opciones: pago mínimo, pago total o un valor diferente. La plata
   de más se abona a la deuda en general; él no escoge a qué compra va.
2. **Cuotas iguales**: cada compra se paga en cuotas del mismo valor.

Cómo lo hace Nu (cifras de ejemplo):

- Avance de $1.000.000 a 8 cuotas: 8 cuotas de **$125.000** exactos y una "Comisión" de **$5.000** que se
  cobró en la primera fecha de pago, junto con la cuota 1. "Por pagar: $1.005.000".
- La cuota de Nu es **solo capital**. Los intereses no van dentro de cada cuota: el extracto los cobra en una
  línea aparte para toda la tarjeta ("Intereses + $20.000").
- Extracto del mes: deuda del mes, intereses, comisiones por servicio, cargos por conversión, cuota de
  manejo, abonos → **PAGO MÍNIMO**. Además **PAGO TOTAL** (toda la deuda). Fecha límite, fecha de corte y
  periodo facturado.
- Las comisiones son frecuentes: "Comisión por servicio" de $5.000 en cada avance y "Comisión por cambio" en
  compras en moneda extranjera.
- Muchas compras van a 1 cuota y se pagan completas en el siguiente extracto.

## 2. Lo que la app hace hoy

- El capital ya se divide en partes iguales (`q = D ÷ n`; el residuo va a la primera cuota). El interés de cada
  cuota se calcula sobre el capital debido al corte que la generó (diseño 2026-11-10, §5.2).
- Lo que se ve como "cuota" de cada compra es **capital + interés**. Por eso las cuotas salen distintas
  ("Próxima: $145.000") y no se parecen a las de Nu.
- "Pagar tarjeta" ya existe: monto libre con los atajos "Lo de este mes" y "Todo". Cuando hay plata de más,
  el desglose pregunta a qué compra va y si se termina antes o se baja la cuota.
- Las compras no tienen comisión.

## 3. Decisiones del dueño (2026-12-11)

- **Opción A**: mostrar la tarjeta como el extracto. La forma de calcular capital e interés **no cambia**.
- Cada compra muestra su cuota **solo de capital**, igual todos los meses.
- Los intereses, la cuota de manejo y las comisiones se muestran aparte, a nivel de tarjeta, como en el extracto.
- "Pagar tarjeta" ofrece **Pago mínimo**, **Pago total** y **Otro valor**.
- La plata de más va a la deuda general **sin preguntar**, y se descuenta del próximo pago (ver §6.3).
- **Comisiones**: al registrar una compra o un avance se puede poner una comisión, que se cobra completa en el
  siguiente pago.

## 4. Enfoques considerados

| Enfoque | Qué es | Por qué sí o no |
|---|---|---|
| **A. Presentar como el extracto (elegido)** | Misma cuenta de fondo; la cuota se muestra sin interés y el interés va en una línea de la tarjeta | Da las mismas cuotas que Nu, no cambia la deuda guardada y reutiliza el cálculo ya probado |
| B. Cuota fija con interés incluido (sistema francés) | Una cuota igual que ya trae el interés adentro | Descartado: Nu no mete el interés en la cuota, así que tampoco cuadraría con el extracto, y cambiaría todas las cuentas guardadas |
| C. Copiar el interés diario de Nu | Interés por días sobre el saldo total de la tarjeta | Descartado por ahora: Nu no publica el método exacto, y cambiar el cálculo pone en riesgo los pagos ya guardados |

## 5. Objetivos, no objetivos y lo que sería un fracaso

**Objetivos**
- Las cuotas de cada compra en la app son las mismas de Nu (por ejemplo, 8 × $125.000).
- La tarjeta muestra un resumen como el del extracto, con pago mínimo y pago total.
- Pagar es elegir entre tres opciones, sin preguntas sobre compras.
- Las comisiones se registran y entran en el pago mínimo.

**No objetivos**
- Que el interés del mes coincida peso a peso con Nu. Nu calcula por días y la app por mes sobre el saldo al
  corte; la diferencia debería ser pequeña. Se le dice al dueño en la pantalla de ayuda y en el informe final.
- Comisión por cambio automática (el dueño la escribe como comisión de esa compra).
- Mora, avances como un tipo aparte (un avance es una compra con comisión), importar el extracto.

**Fracaso aunque funcione**
- Perder o cambiar datos ya guardados: tarjetas, compras, pagos o movimientos.
- Que cambie lo que se debe en total, o la fecha de alguna cuota, para las compras que ya existen.
- Que el pago mínimo o el pago total de la app no sean la suma exacta de las líneas que muestra.
- Que lo repartido de un pago no sume exactamente lo pagado, o que un doble toque registre dos pagos.
- Que una copia de seguridad vieja deje de recuperarse.

## 6. Reglas

### 6.1 Cuota de una compra (lo que se muestra)
- La cuota que se muestra por compra es el **capital** de esa cuota. El interés no se suma ahí.
- Fila de compra: `Avance a cuenta · cuota 4 de 8 · $125.000 el 18 ene 2027`. Si una cuota de capital está
  vencida: `Vencida el 18 dic: $125.000`.
- El cálculo de capital e interés de `packages/domain/src/card` no cambia; solo cambia qué se muestra.

### 6.2 Resumen de la tarjeta (como el extracto)
Para la próxima fecha de pago (la que ya usa "Lo de este mes"):

```
Credito nu                          Fecha límite 18 dic
Periodo 29 oct – 28 nov             (solo si la tarjeta tiene día de corte)
Cuotas del mes          $…          capital vencido + capital del periodo
Intereses               $…          interés vencido + del periodo
Cuota de manejo         $…          manejo vencido + del periodo
Comisiones              $…          comisiones vencidas + del periodo
Adelanto aplicado      −$…          capital de esas cuotas que ya se pagó por adelantado (resta)
──────────────────────────────
Pago mínimo             $…          suma exacta de las cinco líneas (la quinta resta)
Pago total              $…          lo más que se puede pagar hoy (maxPayment, que incluye comisiones pendientes)
```

- Las líneas en cero no se muestran. Si todo es cero, no hay resumen ni botón de pagar (como hoy).
- "Debes en total" sigue igual: capital pendiente.
- Lo vencido se sigue avisando en rojo, como hoy.
- Entre el día de pago y el corte el periodo aún está abierto y sus cuotas no entran al pago mínimo. El resumen lo
  dice: "Este extracto cierra el 28 dic. Después de ese día se suman al pago mínimo las cuotas de tus compras que
  debas pagar el 18 ene". Las cifras no cambian. Sin día de corte no hay periodo ni aviso.

### 6.3 Pagar tarjeta
- Tres opciones: **Pago mínimo** (el valor de 6.2), **Pago total** y **Otro valor** (monto libre). Las dos primeras
  llenan el monto; se puede corregir.
- Se mantienen cuenta, fecha del pago, el desglose antes de confirmar, la firma contra cambios, el identificador
  contra doble toque y "Deshacer último pago de la tarjeta".
- El desglose ya **no pregunta** a qué compra va la plata de más ni si se termina antes o se baja la cuota.
- **La plata de más es un adelanto del próximo pago**, como en Nu (corrección del dueño, 2026-12-11): se abona a
  la deuda en general y se descuenta del próximo pago, así que ese mes se paga menos. En el extracto de Nu se
  ve así: "Abonaste $150.000 → $80.000 a tu pago mínimo, $70.000 a tu pago total".
  - Se abona a las **próximas cuotas de capital** de todas las compras, por fecha de vencimiento: primero todas
    las del mes siguiente, luego las del otro, y así. En la misma fecha, de la compra más antigua a la más nueva.
  - El plan de cada compra **no se recorta ni se recalcula**: siguen las mismas cuotas y fechas. Las cuotas
    adelantadas quedan pagadas en todo o en parte, así que el **pago mínimo de ese mes baja** en lo adelantado.
  - Como baja el capital debido, el interés de los cortes siguientes baja solo (el cálculo actual ya lo hace).
  - No se adelantan cuotas de manejo ni intereses futuros: aún no existen.
  - **Interés ya fijado (decisión de implementación, el dueño puede cambiarla).** Si una cuota ya pasó su corte pero
    todavía no está facturada, su interés ya está fijado. La plata de más paga primero ese interés y luego el capital
    de esa cuota. Solo ocurre cuando esa cuota vence después de la próxima fecha de pago, que en la práctica son las
    tarjetas sin día de corte. "Pago total" incluye ese interés.
  - El resumen muestra "Adelanto aplicado −$…" en el mes en que se descuenta, y el desglose del pago dice en una
    línea "$… quedan como adelanto del pago del 18 ene". Esa línea cuenta solo las compras que siguen debiendo; la que
    queda pagada muestra todo su capital en su propia línea y "… queda pagada".
- Pagar más que el pago total sigue sin permitirse (la app no maneja saldo a favor).
- Los pagos ya guardados con "bajar la cuota" o con otra compra elegida se siguen respetando tal como quedaron.

### 6.4 Comisiones
- Una compra puede tener una **comisión** opcional: dinero, ≥ 0, menor o igual al monto de la compra.
  En Nu solo los **avances** cobran comisión: $5.000, **una sola vez**, en la primera cuota (aclaración del
  dueño, 2026-12-11). En el formulario de compra hay una casilla **"Es un avance"**; al marcarla aparece el campo
  "Comisión del avance" ya lleno con $5.000, que se puede cambiar. Sin la casilla, la compra no tiene comisión.
- Se debe completa en la **primera fecha de pago** de la compra (junto con la cuota 1), como en Nu. No genera interés.
- Reparto de un pago: lo vencido de lo más antiguo a lo más nuevo, y en la misma fecha **manejo, comisión,
  interés, capital**; luego lo del periodo en el mismo orden; luego las comisiones aún no cobradas (ver abajo);
  luego la plata de más como adelanto de las próximas cuotas (§6.3): de cada cuota, primero su interés ya fijado y
  luego su capital (decisión de implementación, el dueño puede cambiarla).
- Movimiento al pagarla: un gasto en la categoría "Intereses y manejo" con la descripción
  `<compra> (comisión)`. Deshacer el pago lo quita, como a los demás.
- Entra en los compromisos del Saldo Real Disponible en su fecha, como una cuota.
- "Debes en total" no la incluye (es capital). Pago total sí.
- Editar la comisión: permitido mientras no se haya pagado nada de ella; después queda fija (mismo trato que el
  monto de una compra con pagos). Eliminar la compra la quita.
- Compras ya guardadas: sin comisión (0). Nada de lo existente cambia.
- **Comisión que aún no entra en un extracto** (decisión de implementación, el dueño puede cambiarla): se debe
  desde el día de la compra, como en Nu ("Pago total: tu deuda hasta hoy"). Por eso:
  - **Pago total** la incluye aunque su fecha de pago no haya llegado; el **pago mínimo** solo cuando ya entró
    en un extracto (vencida o del periodo).
  - Reparto: después de lo del periodo y **antes** del adelanto de cuotas, se pagan las comisiones aún no
    cobradas, de la compra más antigua a la más nueva.
  - Una compra no cuenta como "pagada por completo" ni se cierra mientras deba su comisión.
- **Compra registrada con cuotas ya pagadas (> 0)** (decisión de implementación): su comisión se da por pagada,
  igual que el interés de esas cuotas. No aparece como deuda, no resta del Saldo Real ni crea movimientos.

## 7. Datos
- La comisión es un campo opcional nuevo de la compra; las compras guardadas sin él valen 0. No se transforma nada.
- El reparto de un pago gana un tipo de parte nuevo, "comisión". Los pagos guardados no cambian.
- Copia de seguridad v6: añade la comisión y el tipo de parte nuevo. Las copias v1 a v5 se siguen recuperando y
  su validación de sumas se mantiene.
- Si el almacén necesita versión nueva o no, lo decide quien construye; no se puede perder ni transformar nada.

## 8. Plan por ramas (en secuencia, cada una con pruebas primero y revisión)

| # | Rama | Entrega | Se prueba primero |
|---|---|---|---|
| 1 | `feat/tarjeta-comision-adelanto` | Comisión y adelanto de cuotas en el dominio, el reparto, los compromisos, el guardado y la copia v6 | Sin comisión ni plata de más todo idéntico a hoy. Orden manejo → comisión → interés → capital → comisiones no cobradas → adelanto por fecha. El adelanto baja el pago mínimo siguiente sin cambiar fechas ni número de cuotas. Pagos viejos con "terminar antes"/"bajar cuota" se siguen leyendo igual. Sumas exactas. Copias v1–v5 se recuperan |
| 2 | `feat/tarjeta-extracto` | Resumen de la tarjeta, cuota solo capital en cada compra, Pagar con tres opciones y sin preguntas, campo de comisión en el formulario | Pago mínimo = suma de líneas. El caso del avance: 8 × $125.000 + $5.000 en la primera fecha. Flujo pagar y deshacer en navegador real |

## 9. Lo que queda a quien construye
- Nombres internos, la forma exacta del resumen en pantalla (siguiendo los estilos actuales), y si
  el almacén sube de versión.
- Cómo se muestra el detalle de la plata de más en el desglose, siempre que sea una línea corta.
