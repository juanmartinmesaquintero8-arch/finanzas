'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatMoneyCompact } from '../lib/format';
import { paymentAlertText, type CardPaymentAlert, type CardPaymentReview } from '../lib/payment-alerts';
import styles from './PaymentAlerts.module.css';
import ui from './ui.module.css';

/** Cuántas tarjetas se ven sin tocar nada: con más, el resto de Inicio quedaría fuera de la pantalla. */
const VISIBLE = 2;

interface Props {
  /** null si no se pudo revisar ninguna tarjeta. */
  review: CardPaymentReview | null;
  today: string;
  /** Dirección que abre el pago de una tarjeta. */
  payHref: (cardId: string) => string;
  /** Pantalla de Tarjetas. */
  cardsHref: string;
}

/** Qué no se pudo revisar, en una sola nota; null si se revisó todo. */
function uncheckedText(review: CardPaymentReview | null): string | null {
  if (!review) return 'No pudimos revisar tus pagos de tarjeta. Míralos en Tarjetas.';
  const { unchecked } = review;
  if (unchecked.length === 0) return null;
  const which = unchecked.length === 1 ? unchecked[0]!.cardName : `${unchecked.length} tarjetas`;
  return `No pudimos revisar el pago de ${which}. Míralo en Tarjetas.`;
}

/** Aviso de Inicio: las tarjetas con un pago vencido o que vence pronto. Si no hay nada que decir, no ocupa espacio. */
export function PaymentAlerts({ review, today, payHref, cardsHref }: Props) {
  const [open, setOpen] = useState(false);
  const alerts = review?.alerts ?? [];
  const note = uncheckedText(review);
  if (alerts.length === 0 && !note) return null;
  const hidden = alerts.length - VISIBLE;
  const moreLabel = hidden === 1 ? 'Ver 1 tarjeta más' : `Ver ${hidden} tarjetas más`;
  return (
    <section className={styles.alerts} aria-label="Pagos de tarjeta">
      {alerts.length > 0 && (
        <ul className={styles.list}>
          {(open ? alerts : alerts.slice(0, VISIBLE)).map((alert) => (
            <AlertRow key={alert.cardId} alert={alert} today={today} href={payHref(alert.cardId)} />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Ver menos' : moreLabel}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}
      {note && (
        <div className={`${styles.row} ${styles.unchecked}`}>
          <p className={`${styles.info} ${styles.note}`}>{note}</p>
          <Link href={cardsHref} className={`${ui.buttonGhost} ${styles.pay}`} aria-label="Ver Tarjetas">
            Ver
          </Link>
        </div>
      )}
    </section>
  );
}

function AlertRow({ alert, today, href }: { alert: CardPaymentAlert; today: string; href: string }) {
  return (
    <li className={`${styles.row} ${alert.overdue ? styles.overdue : ''}`}>
      <StateIcon overdue={alert.overdue} />
      <div className={styles.info}>
        {/* Si no caben juntos, el nombre largo se recorta y «vence…» baja entero a su línea: la fecha siempre se lee. */}
        <p className={styles.title}>
          <span className={styles.name}>{alert.cardName}</span> <span>{paymentAlertText(alert, today)}</span>
        </p>
        <p className={styles.amount}>
          Pago mínimo <strong>{formatMoneyCompact(alert.minimumPayment)}</strong>
        </p>
      </div>
      <Link href={href} className={`${ui.button} ${styles.pay}`} aria-label={`Pagar tarjeta ${alert.cardName}`}>
        Pagar
      </Link>
    </li>
  );
}

/** Reloj si aún hay tiempo; triángulo de advertencia si ya venció. */
function StateIcon({ overdue }: { overdue: boolean }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {overdue ? (
        <path d="M12 3.5 2.5 20h19zM12 10v4.5M12 17.3v.1" />
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      )}
    </svg>
  );
}
