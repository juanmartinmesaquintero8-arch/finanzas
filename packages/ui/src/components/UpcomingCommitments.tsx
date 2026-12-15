import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatMoneyView, formatShortDate } from '../lib/format';
import type { Projection } from '../lib/types';
import { upcomingLines, type UpcomingLine } from '../lib/upcoming';
import styles from './UpcomingCommitments.module.css';
import ui from './ui.module.css';

interface Props {
  commitments: Projection['commitments'];
  accountNames: ReadonlyMap<string, string>;
  /** Pantalla de Tarjetas (solo la app móvil): el pago de cada tarjeta lleva ahí. */
  cardsHref?: string;
}

function rowContent(line: UpcomingLine, accountNames: ReadonlyMap<string, string>): ReactNode {
  const { date, accountId, amount } = line.kind === 'card' ? line : line.commitment;
  const title = line.kind === 'card' ? line.title : line.commitment.description;
  const summary = line.kind === 'card' ? line.summary : undefined;
  const meta = [formatShortDate(date), accountNames.get(accountId) ?? 'Cuenta', summary].filter(Boolean).join(' · ');
  return (
    <>
      <span className={styles.info}>
        <span className={styles.desc}>{title}</span>
        <span className={styles.meta}>{meta}</span>
      </span>
      <span className={styles.amount}>{formatMoneyView(amount)}</span>
    </>
  );
}

/**
 * Próximos compromisos (los 5 primeros del periodo elegido). Lo de una misma tarjeta en una misma fecha
 * va en una sola línea, «Pago de …», para que las compras con tarjeta no tapen los demás pagos.
 */
export function UpcomingCommitments({ commitments, accountNames, cardsHref }: Props) {
  const next = upcomingLines(commitments).slice(0, 5);
  return (
    <section className={ui.stack} aria-labelledby="upcoming-title">
      <h2 id="upcoming-title" className={styles.title}>
        Próximos compromisos
      </h2>
      {next.length === 0 ? (
        <p className={`${ui.card} ${ui.empty}`}>No tienes pagos programados en este periodo.</p>
      ) : (
        <ul className={`${ui.card} ${styles.list}`}>
          {next.map((line) => (
            <li key={line.key} className={styles.item}>
              {line.kind === 'card' && cardsHref ? (
                <Link href={cardsHref} className={`${styles.row} ${styles.rowLink}`}>
                  {rowContent(line, accountNames)}
                </Link>
              ) : (
                <div className={styles.row}>{rowContent(line, accountNames)}</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
