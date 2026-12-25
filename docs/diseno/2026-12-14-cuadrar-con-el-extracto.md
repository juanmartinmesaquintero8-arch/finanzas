# Diseño: cuadrar una compra con el extracto y abonar como el banco

Fecha: 2026-12-14. Sigue a `2026-12-11-tarjeta-como-nu.md`. Todas las cifras de este documento son inventadas.

## 1. Intención

El dueño comparó la app con el extracto de su banco y los números no coincidieron:

- Una compra quedó con un saldo distinto al del banco. La app no tiene cómo corregirlo sin deshacer pagos.
- Cuando paga de más, la app adelanta las cuotas siguientes una por una. El banco hace otra cosa (§3).
- El pago mínimo de la app no puede igualar el del banco, porque el banco calcula los intereses por días.

Lo que pidió (2026-12-14):

1. **Cuadrar con el extracto**: escribir en una compra lo que dice el banco y que la app lo use desde ahí.
2. **Abonar como el banco**: la plata de más primero cubre el próximo pago y lo que sobra baja por igual las
   cuotas siguientes.

Quedan fuera de este documento, en ramas aparte: corregir el día de corte cuando ya hay pagos, y un solo
renglón por tarjeta en Inicio.

## 2. Objetivos y lo que sería un fracaso

**Objetivos**
- Después de cuadrar las compras de una tarjeta con su extracto, el pago mínimo y el pago total de la app son
  **iguales, al peso,** a los del extracto.
- Cuadrar no crea movimientos ni cambia el saldo de ninguna cuenta.
- Cuadrar se puede quitar y la compra vuelve exactamente a como estaba.
- Un pago con plata de más reparte como el banco (§3), y el desglose lo explica antes de confirmar.

**Fracaso**
- Una cifra de la app cambia sin que el dueño haya cuadrado o pagado.
- Se pierde o cambia un pago ya guardado.
- Una copia de seguridad hecha con esta versión no se puede recuperar en ella.

## 3. Cómo abona el banco (verificado con dos extractos del dueño)

Ejemplo con cifras inventadas: un avance de $600.000 a 6 cuotas de $100.000. Las cuotas 1 y 2 ya están pagadas,
así que quedan 4 ($400.000). Antes del próximo corte el dueño paga $140.000 más de lo que debía:

1. **Primero el próximo pago.** $100.000 cubren el capital de la cuota 3, aunque su corte aún no haya llegado.
   El extracto siguiente solo cobra los intereses de ese mes y lo muestra como "Abono" que resta del mínimo.
2. **Lo que sobra baja todas las demás por igual.** $40.000 bajan el saldo de las cuotas 4 a 6 de $300.000 a
   $260.000, y el banco las vuelve a repartir: 3 cuotas de $86.667, $86.667 y $86.666.

Lo comprobamos con los extractos reales del dueño: el abono al mínimo, el saldo que queda y la cuota nueva
salen exactos al centavo.

**No sabemos** a qué compra va lo que sobra cuando hay varias con cuotas por delante: en el caso real solo había
una. Decisión provisional: a la compra **más antigua** primero, hasta bajarla a cero, y luego a la siguiente.
Se revisa con el próximo extracto que lo muestre.

## 4. Cuadrar una compra con el extracto

### 4.1 Lo que el dueño escribe
En cada compra abierta, un botón **"Cuadrar con el extracto"** abre un formulario con:

| Campo | Ejemplo | Regla |
|---|---|---|
| Fecha límite del extracto | 18 dic | La próxima fecha de pago de la tarjeta; se muestra, no se escribe |
| Capital que cobra este extracto | $0 | ≥ 0 |
| Intereses que cobra este extracto | $9.000 | ≥ 0 |
| Saldo que queda después | $330.000 | ≥ 0 |
| Cuotas que faltan | 3 | De 1 a 72 si hay saldo; 0 si no |
| Fecha de la siguiente cuota | 18 ene | Después de la fecha límite |

Antes de guardar, la app muestra el antes y el después: lo que esa compra suma al pago mínimo y la deuda total.
La comisión de la compra no se toca, porque ya tiene su propio campo.

### 4.2 Qué hace la app
- La compra guarda **un ajuste**: la fecha en que se hizo, el último pago de la tarjeta que ya existía en ese
  momento (`afterSeq`) y los seis datos del formulario.
- Desde el ajuste, las cuotas de esa compra salen del ajuste y no del monto original:
  - una cuota en la fecha límite con el capital y los intereses escritos (intereses ya fijados, no estimados);
  - luego las cuotas que faltan, mes a mes desde la fecha siguiente, con capital igual (el residuo en la primera)
    e intereses estimados como hoy, sobre el saldo que quede.
- Los pagos de la tarjeta anteriores al ajuste ya no cuentan para esa compra: el extracto ya los incluye.
  Los pagos posteriores se aplican a las cuotas nuevas, como siempre.
- "Debes en total", el pago mínimo, el pago total, el desglose de pago, Inicio y las gráficas usan las cuotas
  nuevas. Ninguna cuenta cambia de saldo.
- La compra muestra una línea pequeña: «Cuadrada con el extracto el 14 dic».

### 4.3 Cambiar o quitar el ajuste
- Volver a cuadrar reemplaza el ajuste anterior. Igual que quitarlo, solo se puede si ningún pago posterior al
  ajuste tocó la compra: esos pagos se repartieron con las cuotas del ajuste y otro plan no los entendería. La fila
  lo avisa antes (qué deshacer y desde qué fecha) y no muestra los botones mientras tanto.
- **Quitar el ajuste** devuelve la compra a como estaba. Solo se puede si no hay pagos de la tarjeta después del
  ajuste que hayan tocado esa compra; si los hay, se explica cuáles deshacer primero.
- "Deshacer último pago de la tarjeta" no puede deshacer un pago anterior al ajuste que tocó esa compra, porque
  cambiaría la plata de una cuenta sin cambiar la deuda. El mensaje pide quitar el ajuste primero.

### 4.4 Datos y copias
- El ajuste se guarda dentro de la compra. La base local no cambia de versión.
- Copia de seguridad **v7**: incluye el ajuste. Las copias v1 a v6 se siguen recuperando.
- Validaciones de la copia: los mismos límites que el formulario, fechas válidas, `afterSeq` existente.
- Validaciones de la copia además: el día de pago del ajuste (1 a 31) y que el total que puede cobrar la compra
  cuadrada quepa en los números de la app.
- **Volver a la versión anterior**: la versión anterior no conoce el ajuste. Si una compra cuadrada recibió pagos
  después de cuadrarla, esos pagos se repartieron con las cuotas del ajuste y el plan viejo no los entiende: **la
  tarjeta deja de cargar** (y con ella Inicio y las gráficas). No basta con «quitar los ajustes», porque la app
  no deja quitarlos mientras existan esos pagos. Antes de volver hay que hacer una de estas dos cosas:
  1. En cada compra cuadrada, deshacer con «Deshacer último pago de la tarjeta» los pagos hechos después de
     cuadrarla (la fila dice desde qué fecha), y luego tocar «Quitar ajuste». Hecho esto, la versión anterior
     muestra todo como antes de cuadrar. Los pagos deshechos se vuelven a registrar después.
  2. O recuperar la copia de seguridad hecha antes de publicar esta versión (se pierde lo registrado desde entonces).
- Una copia hecha con la versión anterior (v6) no trae los ajustes: si se recupera, las compras vuelven a sus
  cuotas originales. Si además trae pagos hechos con el ajuste, aplica lo mismo que en el punto anterior.

## 5. Abonar como el banco

- El reparto de un pago queda así:
  1. lo debido, como hoy (lo vencido y lo del periodo);
  2. la comisión aún no facturada, como hoy;
  3. **el próximo pago**: las cuotas de la siguiente fecha de pago (interés ya fijado y capital), como hoy, pero
     solo esa fecha. Es la primera fecha que queda por adelantar en la tarjeta; entran también las compras cuyo día
     de pago cae antes del de la tarjeta en esa misma fecha de pago;
  4. **lo que sobra** baja el saldo de las cuotas siguientes y se reparte por igual (`EXTRA` con `LOWER`, que ya
     existe), compra por compra según §3: la más antigua primero (luego su id), cada una hasta su saldo. Si un pago
     anterior dejó una cuota posterior pagada a medias, primero se termina esa cuota. Si lo que sobra alcanza para
     toda la compra, la compra queda pagada cuota por cuota (sin `EXTRA`).
- Los pagos ya guardados no cambian: cada pago guarda su reparto.
- El desglose antes de confirmar dice, por compra: «$100.000 al pago del 18 ene» y «$40.000 bajan tus cuotas
  siguientes: quedan 3 de $86.667».
- La versión publicada hoy sabe leer `EXTRA` con `LOWER`, pero solo si todo lo anterior a las cuotas que baja está
  pagado por completo, interés incluido. Con la regla nueva, la cuota del pago siguiente queda con su capital pagado
  y su interés aún sin fijar (su corte no ha llegado). En una compra **sin intereses** la versión anterior lo lee
  igual; en una compra **con intereses** no: **la tarjeta deja de cargar**. Comprobado con el código publicado: el
  ejemplo de §3 al 2 % mensual falla con «Antes de abonar de más hay que pagar lo facturado.»; al 0 % da
  100.000, 86.667, 86.667 y 86.666.
- **Versión puente**: antes del reparto nuevo se publica una versión que solo trae el cambio de lectura (abonar de más
  ya no exige pagado el interés de una cuota cuyo corte aún no llega; rama `fix/puente-abonos`, commit 40d5b34). No
  cambia ninguna cifra de lo que hoy carga: solo convierte ese error en un resultado. Con ella publicada y cargada en
  el teléfono antes del reparto nuevo, volver atrás hasta la versión puente es seguro: lee los pagos nuevos y las
  copias hechas con el reparto nuevo, sin deshacer nada.
- Solo para volver más atrás que la versión puente (a una versión sin ese cambio de lectura) hay que hacer una de
  estas dos cosas:
  1. deshacer los pagos con plata de más hechos con esta versión (los que dicen «bajan tus cuotas siguientes»).
     «Deshacer último pago de la tarjeta» solo quita el último pago, así que hay que deshacer, uno por uno desde el
     más reciente, ese pago **y todos los que vinieron después** (también los que no llevan plata de más), y
     registrarlos de nuevo después de volver;
  2. o recuperar la copia de seguridad hecha antes de publicar esta versión (se pierde lo registrado desde entonces).
- Una copia de seguridad hecha con esta versión después de un pago con plata de más en una compra con intereses
  **tampoco se puede recuperar en una versión anterior a la puente**: la tarjeta no carga. Para volver ahí sirve solo una copia
  hecha antes de ese pago, o una hecha después de deshacerlo como dice el punto 1.

## 6. Criterios de aceptación

1. Con un escenario de prueba inventado, armado con la misma forma del extracto real del dueño (una compra con
   cuota ya cubierta por un abono, un avance con comisión, una compra a 1 cuota y la cuota de manejo), después
   de cuadrar, el pago mínimo de la app es igual al del extracto, al peso, y el pago total también.
2. Cuadrar no cambia el saldo de ninguna cuenta ni crea movimientos.
3. Quitar el ajuste devuelve exactamente las mismas cifras que antes de cuadrar.
4. El ejemplo de §3 da $100.000 al próximo pago y 3 cuotas de $86.667 / $86.667 / $86.666.
5. Pagar con plata de más y luego deshacer ese pago devuelve las cifras de antes.
6. Una copia v7 se recupera completa; v1 a v6 siguen funcionando.
7. Ninguna prueba existente se rompe, salvo las que verifican el reparto viejo de la plata de más, que se
   actualizan a la regla nueva.
8. Rendimiento: calcular la tarjeta con 5.000 compras no tarda más que hoy; cuadrar no hace más lecturas de la base
   que editar una compra.

## 7. Orden de trabajo

1. Rama `feat/tarjeta-cuadrar-extracto`: dominio del ajuste, servicio, formulario, copia v7, e2e.
2. Después, sobre ella, el reparto de §5.
3. Revisión de código de toda la rama antes de unir. Se publica solo con el permiso del dueño.
