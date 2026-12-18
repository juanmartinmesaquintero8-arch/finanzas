# Diseño: que no se pase la fecha de pago de una tarjeta

Fecha: 2026-12-18. Todas las cifras y nombres de este documento son inventados.

## 1. Qué hace

Dos ayudas para cada tarjeta, que se complementan:

- **«Recordarme el pago»** (Programados → Tarjetas): descarga un archivo de calendario. Al abrirlo y guardarlo, el
  calendario del celular avisa cada mes aunque la app esté cerrada. Es como anotar el pago en la agenda de la cocina.
- **Aviso en Inicio**: cuando faltan 5 días o menos, o ya hay algo vencido, Inicio lo dice arriba, con el pago mínimo y
  un botón que abre el pago de esa tarjeta.

## 2. Por qué no notificaciones de la app

Para que una app web avise estando cerrada, un servidor tiene que enviarle el mensaje. Ese servidor tendría que saber
las tarjetas y sus fechas, y aquí los datos no salen del celular. El calendario ya sabe avisar sin internet y sin nosotros.

## 3. El recordatorio

- Evento mensual a las 9:00 a. m. (hora del celular) el día de pago, desde la próxima fecha que no ha pasado; hoy cuenta.
- Tres avisos: 5 días antes, 1 día antes y a la hora del evento.
- Pago el 29, 30 o 31: en los meses más cortos cae el último día, igual que en la app.
- El archivo no lleva montos: cambian cada mes y el texto puede verse con la pantalla bloqueada. Sí lleva el nombre de
  la tarjeta.
- Cada tarjeta usa siempre el mismo identificador, para que un calendario que lo respete reemplace el recordatorio en vez
  de repetirlo.
- Después de tocar el botón se explica qué hacer. No se dice que quedó guardado, porque la app no puede saberlo.

## 4. El aviso en Inicio

| Situación | Texto |
|---|---|
| Faltan de 5 a 2 días | «Visa Azul vence en 3 días» |
| Falta 1 día | «Visa Azul vence mañana» |
| Es hoy | «Visa Azul vence hoy» |
| Hay algo vencido | «Visa Azul venció el 18 dic» |

- El monto es el «Pago mínimo» de la pantalla de la tarjeta: sale de la misma cuenta, no de una copia. Si es 0, no hay aviso.
- La fecha es la de lo más antiguo que falta por pagar. Con algo vencido, el mínimo también lo incluye.
- Primero lo vencido y después lo más próximo. Se ven dos tarjetas; las demás se abren con «Ver … más».
- Lo vencido cambia de ícono, de palabra y de color: no depende solo del color.
- Al volver a la app otro día, o si pasa la medianoche con la app a la vista, Inicio se actualiza con la fecha nueva.
- Si los datos de una tarjeta no se pueden leer, una nota neutra lo dice («No pudimos revisar el pago de Visa Azul.
  Míralo en Tarjetas.») y las demás tarjetas avisan igual. Callar parecería «no debes nada».

## 5. Límites

- Si cambia el día de pago, hay que borrar el recordatorio viejo y agregarlo de nuevo. La app no puede tocar el calendario.
- El calendario avisa todos los meses, aunque ese mes no haya nada que pagar o ya se haya pagado.
- Cada aplicación de calendario decide cómo importa los avisos y las repeticiones: conviene revisar el evento al guardarlo.
- Con pago el 29 o el 30, la regla usa `BYSETPOS` («el último de estos días»), que es estándar pero algunos calendarios
  pueden ignorar: ahí el evento saldría repetido los días 28, 29 y 30. Con pago el 31 se usa «el último día del mes»
  (`BYMONTHDAY=-1`), y del 1 al 28 el día a secas; esas dos formas se entienden mejor.
- El aviso sigue en Inicio si el pago se hizo por fuera y no se registró en la app: la app no puede saberlo.
- Entre el pago y el corte, el mínimo aún no trae las compras del periodo. Si el corte es menos de 5 días antes del pago,
  el aviso aparece (o sube de monto) al pasar el corte, igual que en la pantalla de la tarjeta.

## 6. Criterios de aceptación

1. El archivo se descarga sin internet y sin bloqueos de seguridad, y cumple el estándar de calendarios (RFC 5545).
2. Con día de pago 31, el evento cae el 28 de febrero (29 si es bisiesto) y el 30 de abril.
3. Un nombre con comas, emojis o muy largo no daña el archivo.
4. A 6 días no hay aviso; a 5, 1 y 0 sí; vencido sí; con mínimo 0 o ya pagado, no.
5. El monto del aviso es igual al «Pago mínimo» de la tarjeta, al peso.
6. El botón del aviso abre «Pagar tarjeta» de esa tarjeta, y después de pagar el mínimo el aviso desaparece.
7. Con una tarjeta dañada, las demás siguen avisando y la dañada se nombra; la siguiente carga lo intenta otra vez.
8. Inicio no hace lecturas nuevas a la base de datos por este aviso.
