/**
 * Interruptor del cambio de día de corte en una tarjeta que ya tiene pagos.
 *
 * Apagado: se niega como siempre («primero deshazlos»), pero la app ya lee, conserva y copia el historial del corte.
 * Así, volver desde la versión que lo enciende a una versión apagada nunca deja una tarjeta sin poder abrirse.
 * Se publica primero apagado y después, en un cambio aparte de una sola línea, encendido.
 */
export const CUT_CHANGE_WITH_PAYMENTS: boolean = false;
