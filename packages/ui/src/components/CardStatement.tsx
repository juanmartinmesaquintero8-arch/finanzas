import { statementLines } from '../lib/cards';
import { formatDueDate, formatMoneyCompact, formatShortDate } from '../lib/format';
import type { CardStatementView } from '../lib/types';
import styles from './CreditCards.module.css';

/** "29 oct – 28 nov". Si el periodo cruza de año, los dos extremos llevan su año: con uno solo, el otro se presta a duda. */
function periodText({ from, to }: NonNullable<CardStatementView['period']>, today: string): string {
  const format = from.slice(0, 4) === to.slice(0, 4) ? (day: string) => formatDueDate(day, today) : formatShortDate;
  return `Periodo ${format(from)} – ${format(to)}`;
}

/** El extracto de la próxima fecha de pago: las líneas que suman el pago mínimo y, aparte, el pago total. */
export function CardStatement({ cardName, statement, today }: { cardName: string; statement: CardStatementView; today: string }) {
  const { dueDate, period } = statement;
  return (
    <section className={styles.statement} aria-label={`Extracto de ${cardName}`}>
      <div>
        <p className={styles.statementDue}>{`Fecha límite ${formatDueDate(dueDate, today)}`}</p>
        {period && <p className={styles.meta}>{periodText(period, today)}</p>}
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
      {/* Entre el pago y el corte el mínimo aún no trae las cuotas de la fecha límite: sin este aviso parecería que no se debe nada. */}
      {period && !period.closed && (
        <p className={styles.help}>
          {`Este extracto cierra el ${formatDueDate(period.to, today)}. Después de ese día se suman al pago mínimo las cuotas de tus compras que debas pagar el ${formatDueDate(dueDate, today)}.`}
        </p>
      )}
      {BigInt(statement.interest) > 0n && <p className={styles.help}>Los intereses son un estimado: el banco los calcula por días y pueden variar unos pesos.</p>}
    </section>
  );
}
