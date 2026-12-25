# Diseño: cuánto se pagará de tarjeta los próximos meses

Fecha: 2026-12-18. Todas las cifras y nombres de este documento son inventados.

## 1. Qué hace

En Programados → Tarjetas, el botón **«Próximos meses»** de cada tarjeta muestra una barra por mes, desde el próximo pago
hasta la última cuota conocida. Al tocar una barra se ve cuánto se pagaría ese mes y qué incluye. Es como pasar las hojas
del calendario y ver en cada una el recibo que viene.

- Con varias tarjetas hay un selector con cada una y **«Todas»**, que las suma. Con una sola no hace falta.
- Siempre dice que es un estimado y que no cuenta las compras futuras.
- Solo mira: no guarda ni cambia nada. Funciona sin internet.

## 2. Las cuentas

No hay una segunda versión de ninguna regla: las cuotas, los intereses, las comisiones y el manejo salen de las mismas
funciones que usan la pantalla de la tarjeta e Inicio. Lo nuevo (`upcoming-payments.ts`) solo los agrupa.

| Tema | Regla |
|---|---|
| Mes | El de la **fecha de pago** de la tarjeta que cobra la cuota, con «hoy» en hora de Colombia |
| Pago el 29, 30 o 31 | En un mes más corto, su último día, como en toda la app |
| Compra con otro día de vencimiento | Va en el pago que la cobra, y la línea dice su propia fecha |
| Vencido | Va completo en el primer pago, en líneas aparte y con «Incluye lo vencido: $X» |
| Manejo de todos los meses | Hasta el mes de la última cuota; sin cuotas, solo el próximo pago |
| Manejo de los meses con compras | Solo el que ya causaron las compras hechas; no se adivinan compras futuras. Un mes sin manejo lo explica |
| Mes intermedio sin pagos | Se muestra en $0, para que las barras no salten meses |

Con pruebas al azar (manejo, comisiones, compras cuadradas con el extracto, pagos parciales y de más, cambios de corte) se
comprueba que:

- las líneas suman exactamente el mes;
- el capital de todos los meses suma la deuda de la tarjeta;
- el próximo mes menos lo que la vista dice que suma de más es el **«Pago mínimo»** de la tarjeta.

Normalmente el mes de un extracto ya cerrado es igual al «Pago mínimo», y con el extracto abierto puede ser mayor,
porque el mínimo solo trae lo ya cobrado. La vista no adivina la causa: solo dice la diferencia, «Este mes suma $X más que
el pago mínimo que muestra la tarjeta.».

Una prueba guarda la huella de lo que calcula la app sobre 200 historias fijas, sacada con el código de antes de acelerar
el reparto de los pagos: si una cifra cambia, la prueba falla.

## 3. La pantalla

- **Barras que se deslizan, no agrupadas por año.** Una compra admite hasta 72 cuotas. Agrupar por año escondería lo que
  se busca, que es el mes. La tira se desliza sola, sin mover la página, y cada enero lleva su año.
- Cada barra es un botón que dice «Enero, más o menos $184.500». El mes elegido se distingue por el color y porque su
  nombre va en negrita dentro de una píldora. Con el teclado: flechas, Inicio y Fin.
- «Volver» y el «atrás» del celular regresan a la lista, en el mismo punto.
- Si los datos de una tarjeta no se pueden calcular, una nota neutra lo dice y las demás se muestran.
- Un mes con algo por pagar tiene barra visible, aunque sea muy chico; solo un mes en $0 queda sin barra.
- Si hay dos cálculos en vuelo, se muestra el último que se pidió.
- Contraste medido (claro / oscuro): nombre del mes 6,8 / 7,95; barra gris 3,75 / 5,06; barra elegida 6,5 / 8,6.

## 4. Límites

- El cálculo se hace al abrir la vista, para no demorar Inicio ni la lista. Se actualiza al volver a abrirla.
- Los intereses son un estimado: el banco los calcula por días.
- Una primera cuota puesta para dentro de muchos años deja muchos meses en $0 antes de ella.
- **Diferencia conocida después de un cambio de corte.** En pocos casos (21 de 6.641 extractos cerrados en una prueba al
  azar, todos con un cambio de corte antes de la compra) el «Pago mínimo» de la tarjeta trae algo distinto de lo que
  muestran Inicio y esta vista, aunque el extracto ya cerró. Ejemplo inventado: corte del 14 cambiado al 25, compra a 72
  cuotas y pago el 18; la vista dice $1.250.316 y el «Pago mínimo» $1.250.315. La diferencia ya existía antes de esta
  vista; aquí solo se muestra («Este mes suma $1 más…»). Alinear el cálculo del mínimo queda como tarea aparte.
- **Un paso de más en el historial.** Al abrir la vista se agrega un paso para que el «atrás» del celular la cierre. Si se
  sale por el menú de abajo, o se recarga, con la vista abierta, ese paso queda: el siguiente «atrás» parece no hacer nada
  una vez. No se pierde nada ni se sale de la app. Borrarlo al salir podría romper la navegación de la app.

## 5. Criterios de aceptación

1. La vista abre en la tarjeta tocada y en su próximo pago.
2. Las tres igualdades de la sección 2 se cumplen en las pruebas al azar.
3. Con 48 meses, a 320 px, la página no se desborda y cada barra se puede tocar (44 px o más).
4. Nada se calcula antes de abrir la vista.
5. Sin pagos dice «No tienes pagos pendientes en esta tarjeta.».
6. Todo funciona sin internet.
