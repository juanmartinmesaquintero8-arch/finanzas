'use client';

import { useEffect, useState, type RefObject } from 'react';
import type { CardsApi } from '../lib/cards';
import { formatGroupedDigits, formatMoneyCompact, parseAmountInput } from '../lib/format';
import type { CardView } from '../lib/types';
import styles from './CreditCards.module.css';
import ui from './ui.module.css';

/** Qué opción llenó el monto: las del extracto o un valor escrito a mano. */
export type PaymentChoice = 'minimum' | 'total' | 'other';

type Options =
  | { state: 'loading' }
  | { state: 'ready'; minimum: string; total: string }
  /** No hay fecha o no hay nada que pagar: se explica, pero no es un error. */
  | { state: 'empty'; text: string }
  | { state: 'failed'; error: string; retry: boolean };

const LOADING: Options = { state: 'loading' };
const NO_DATE: Options = { state: 'empty', text: 'Elige la fecha del pago para ver las opciones.' };
const NOTHING: Options = { state: 'empty', text: 'En esta fecha no hay nada que pagar.' };
const FAILED: Options = { state: 'failed', error: 'No pudimos calcular las opciones de pago.', retry: true };

/** Al escribir el año con teclado, el campo va dando 0002, 0020, 0202…: la fecha aún no está completa. */
const isComplete = (day: string): boolean => day !== '' && Number(day.split('-')[0]) >= 2000;

/** El pago mínimo y el pago total al día elegido. `reload` los vuelve a pedir, por si la tarjeta cambió. */
export function usePaymentOptions(api: CardsApi, cardId: string, paidOn: string): { options: Options; reload: () => void } {
  const [options, setOptions] = useState<Options>(LOADING);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!isComplete(paidOn)) {
      setOptions(NO_DATE);
      return undefined;
    }
    let active = true;
    setOptions(LOADING);
    api.paymentShortcuts(cardId, paidOn).then(
      (r) => {
        if (!active) return;
        if (!r.ok) setOptions({ state: 'failed', error: r.error, retry: r.retry === true });
        else setOptions(BigInt(r.max) > 0n ? { state: 'ready', minimum: r.thisMonth, total: r.max } : NOTHING);
      },
      () => active && setOptions(FAILED),
    );
    return () => {
      active = false;
    };
  }, [api, cardId, paidOn, turn]);
  return { options, reload: () => setTurn((n) => n + 1) };
}

interface Props {
  options: Options;
  card: CardView;
  amountText: string;
  choice: PaymentChoice | null;
  onPick: (text: string, choice: PaymentChoice) => void;
  onOther: () => void;
  onRetry: () => void;
  groupRef: RefObject<HTMLDivElement | null>;
}

/** Las opciones del monto o, si no se pueden dar, por qué. El grupo siempre está: ahí se queda el foco al reintentar. */
export function PaymentOptions({ options, card, amountText, choice, onPick, onOther, onRetry, groupRef }: Props) {
  // Mientras llegan, cada opción ocupa lo que ocupará su cifra (la del extracto), sin mostrarla: puede no ser la de esa fecha.
  const loading = options.state === 'loading';
  const amounts = loading ? { minimum: card.statement?.minimumPayment ?? '0', total: card.statement?.totalPayment ?? card.debt } : options.state === 'ready' ? options : null;
  const chip = (option: PaymentChoice, label: string, amount: string) => (
    <button
      type="button"
      className={`${ui.chip} ${styles.shortcut}`}
      disabled={loading}
      // Se ve elegida solo mientras el monto sea el suyo: al cambiar la fecha, el valor de la opción puede ser otro.
      aria-pressed={!loading && choice === option && parseAmountInput(amountText) === amount}
      onClick={() => onPick(formatGroupedDigits(amount), option)}
    >
      <span>{label}</span>
      <span className={`${styles.shortcutAmount} ${loading ? styles.reserved : ''}`} aria-hidden={loading || undefined}>
        {formatMoneyCompact(amount)}
      </span>
    </button>
  );
  return (
    <div ref={groupRef} tabIndex={-1} role="group" aria-label="Opciones de pago" aria-busy={loading} className={styles.shortcuts}>
      {amounts && (
        <div className={ui.chips}>
          {BigInt(amounts.minimum) > 0n && chip('minimum', 'Pago mínimo', amounts.minimum)}
          {chip('total', 'Pago total', amounts.total)}
          <button type="button" className={`${ui.chip} ${styles.shortcut}`} aria-pressed={choice === 'other'} onClick={onOther}>
            Otro valor
          </button>
        </div>
      )}
      {options.state === 'empty' && <p className={styles.help}>{options.text}</p>}
      {options.state === 'failed' && (
        <p role="alert" className={ui.alert}>
          {options.error}
        </p>
      )}
      {options.state === 'failed' && options.retry && (
        <button type="button" className={`${ui.chip} ${styles.shortcut} ${styles.retry}`} onClick={onRetry}>
          Reintentar
        </button>
      )}
    </div>
  );
}
