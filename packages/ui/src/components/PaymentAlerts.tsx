import Link from 'next/link';
import { formatMoneyCompact } from '../lib/format';
import { paymentAlertText, type CardPaymentAlert } from '../lib/payment-alerts';
import styles from './PaymentAlerts.module.css';
import ui from './ui.module.css';

/** Cuántas tarjetas se ven sin tocar nada: con más, el resto de Inicio quedaría fuera de la pantalla. */
const VISIBLE = 2;

interface Props {
  /** En orden de urgencia. */
  alerts: readonly CardPaymentAlert[];
  today: string;
  /** Dirección que abre el pago de una tarjeta. */
  payHref: (cardId: string) => string;
}

/** Aviso de Inicio: las tarjetas con un pago vencido o que vence pronto. Sin avisos no ocupa espacio. */
export function PaymentAlerts({ alerts, today, payHref }: Props) {
  if (alerts.length === 0) return null;
  const rest = alerts.slice(VISIBLE);
  const list = (items: readonly CardPaymentAlert[]) => (
    <ul className={styles.list}>
      {items.map((alert) => (
        <AlertRow key={alert.cardId} alert={alert} today={today} href={payHref(alert.cardId)} />
      ))}
    </ul>
  );
  return (
    <section className={styles.alerts} aria-label="Pagos de tarjeta">
      {list(alerts.slice(0, VISIBLE))}
      {rest.length > 0 && (
        <details>
          <summary className={styles.more}>
            {rest.length === 1 ? 'Ver 1 tarjeta más' : `Ver ${rest.length} tarjetas más`}
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          {list(rest)}
        </details>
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
