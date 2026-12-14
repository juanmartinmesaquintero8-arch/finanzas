import { statementLines } from '../lib/cards';
import { formatDueDate, formatMoneyCompact } from '../lib/format';
import type { CardStatementView } from '../lib/types';
import styles from './CreditCards.module.css';

/** El extracto de la próxima fecha de pago: las líneas que suman el pago mínimo y, aparte, el pago total. */
export function CardStatement({ cardName, statement, today }: { cardName: string; statement: CardStatementView; today: string }) {
  const { dueDate, period } = statement;
  return (
    <section className={styles.statement} aria-label={`Extracto de ${cardName}`}>
      <div>
        <p className={styles.statementDue}>{`Fecha límite ${formatDueDate(dueDate, today)}`}</p>
        {period && <p className={styles.meta}>{`Periodo ${formatDueDate(period.from, today)} – ${formatDueDate(period.to, today)}`}</p>}
      </div>
      <dl className={styles.statementList}>
        {statementLines(statement).map((line) => (
          <div key={line.label} className={styles.statementRow}>
            <dt>{line.label}</dt>
            {/* El signo menos va escrito (U+2212): que resta no depende del color ni de la vista. */}
            <dd>{`${line.negative ? '\u2212' : ''}${formatMoneyCompact(line.amount)}`}</dd>
          </div>
        ))}
        <div className={`${styles.statementRow} ${styles.statementTotal}`}>
          <dt>Pago mínimo</dt>
          <dd>{formatMoneyCompact(statement.minimumPayment)}</dd>
        </div>
        <div className={`${styles.statementRow} ${styles.statementTotal}`}>
          <dt>Pago total</dt>
          <dd>{formatMoneyCompact(statement.totalPayment)}</dd>
        </div>
      </dl>
      {BigInt(statement.interest) > 0n && <p className={styles.help}>Los intereses son un estimado: el banco los calcula por días y pueden variar unos pesos.</p>}
    </section>
  );
}
