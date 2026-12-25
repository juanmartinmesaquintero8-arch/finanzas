# Diseño: cambiar el día de corte de una tarjeta que ya tiene pagos

Fecha: 2026-12-15. Sigue a `2026-12-11-tarjeta-como-nu.md`. Todas las cifras de este documento son inventadas.

## 1. Qué resuelve

Si una tarjeta se registró con un día de corte equivocado (por ejemplo, el 1 cuando el banco corta el 28) y ya
tiene pagos, antes no se podía corregir sin deshacer los pagos. Ahora se puede: lo que ya cortó queda como estaba
y desde el día del cambio la tarjeta corta el día nuevo.

## 2. La regla

- La tarjeta guarda su día de corte vigente y, si cambió con pagos, un **historial**: cada día de corte anterior
  con el último día en que rigió (el día antes del cambio).
- Cada extracto se identifica por su **fecha de pago**. Su corte es el último antes de esa fecha con el día que
  regía; si ese corte ya pasó al cambiar, se conserva. Si no, corta el día nuevo, **nunca antes del día del cambio**.
- Todo lo que depende del corte usa esa misma regla: cuotas, intereses, extracto, pago mínimo, cuotas de manejo,
  la primera cuota que se sugiere al registrar una compra y la validación de los pagos.
- Las fechas de las primeras cuotas que ya estaban guardadas no cambian.
- Si con el corte nuevo algún pago guardado dejaría de cuadrar, el cambio no se guarda y la app dice desde qué
  pago hay que deshacer.
- Sin pagos, el corte nuevo rige para todo, también lo de antes, y el historial se borra.
- Quitarle el corte a una tarjeta con pagos, o ponérselo a una que no tenía, sigue sin poderse.
- Se guardan como máximo 24 cambios.

## 3. El extracto de transición

El primer extracto después del cambio empieza el día siguiente al último corte viejo y termina en el primer corte
nuevo. Puede ser más corto o más largo que un mes.

Ejemplo (pago el 15): corte 1 hasta el 15 dic, desde el 16 dic corte 28.

| Extracto | Periodo | Se paga |
|---|---|---|
| ya cortado | 2 nov – 1 dic | 15 dic |
| transición | 2 dic – 28 dic | 15 ene |
| normal | 29 dic – 28 ene | 15 feb |

Con pago a fin de mes (29, 30 o 31) hay cortes viejos que no tienen fecha de pago propia; igual cierran un
periodo, y el de transición empieza después de ellos.

## 4. Cuotas de manejo

Una cuota por mes calendario, que se cobra en el primer extracto que corta desde el día 1 de ese mes. Con un solo
día de corte esto es lo mismo de siempre. Con manejo fijo, al cambiar el corte no aparece ni se pierde ningún mes;
solo cambia cuándo se paga:

- **Corte más temprano** (28 → 5): sale un extracto largo con **dos** cuotas de manejo juntas (por ejemplo
  $36.000 en vez de $18.000). No es un cobro de más: la cuota del mes siguiente se adelanta.
- **Corte más tarde** (1 → 28): sale un extracto corto **sin** cuota propia; esa cuota pasa al extracto siguiente.

Con manejo **por movimiento** la cuota de un mes depende de que haya compras en su ciclo. Al cambiar el corte los
ciclos cambian, así que un mes puede quedar con compras o sin ellas y su cuota aparecer o desaparecer. Lo que no
cambia nunca es un extracto que ya cortó: no gana ni pierde una cuota de manejo, tampoco por una compra registrada
después. Una compra que entra en un extracto de transición sin cuota propia cuenta para el mes siguiente.

## 5. Lo que ve el dueño

Al cambiar el día de corte en «Editar tarjeta», antes de guardar aparece «Cortar el día N» con:

- el próximo extracto con el corte nuevo y con el de antes, y cuándo se paga;
- cuánto cambia el pago mínimo de ese extracto;
- las cuotas de manejo que cambian de fecha.

«Sí, cambiar el corte» guarda; «Volver» regresa al formulario sin guardar.

## 6. Límites

- No se modela que el banco corra el corte un día por fines de semana o festivos: la app corta siempre el día
  escrito.
- El historial no se puede editar a mano: para corregir un cambio hecho por error el mismo día, basta volver al
  corte anterior ese día (el cambio se borra). Otro día, el corte vuelve a cambiar desde ese día.

## 7. Cómo se publica y cómo volver atrás

La versión publicada antes de este cambio no conoce el historial: si una tarjeta lo trae, calcula todo con el
corte nuevo, algunos pagos pueden dejar de cuadrar y la tarjeta podría no abrir. Por eso se publica en dos pasos,
con un interruptor (`CUT_CHANGE_WITH_PAYMENTS` en `apps/mobile/src/application/cut-change-switch.ts`):

1. **Primero, apagado.** El cambio de corte con pagos se niega como siempre («primero deshazlos»), pero la app ya
   lee, conserva y copia el historial.
2. **Después, encendido**, en un cambio aparte de una sola línea.

**Copias de seguridad.** Si ninguna tarjeta tiene historial del corte, la copia se escribe como **v7**, el mismo
formato de antes, y la versión publicada antes de la apagada la puede restaurar. Solo cuando alguna tarjeta tiene
historial sale como **v8**; esa copia solo la restauran la versión apagada y la encendida (las anteriores la
rechazan como «versión más nueva», sin tocar nada).

Volver de la versión encendida a la apagada es seguro: la apagada entiende el historial y la tarjeta se ve igual.
Lo que no se debe hacer es volver a una versión anterior a la apagada después de haber cambiado un corte. Si
hiciera falta, primero se pone el corte como estaba el mismo día del cambio (eso borra el historial) o se
restaura una copia hecha antes del cambio.
