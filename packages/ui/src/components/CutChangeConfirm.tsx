'use client';

import { feeImpactText } from '../lib/cards';
import { minimumChangeText, movedFeeText, periodText, type CutChangePreview } from '../lib/cut-change';
import { formatDueDate, formatMoneyCompact } from '../lib/format';
import styles from './CutChange.module.css';
import ui from './ui.module.css';

/** Cuántas cuotas de manejo movidas se nombran; las demás se cuentan. */
const SHOWN_FEES = 3;

interface Props {
  preview: CutChangePreview;
  cutDay: number;
  today: string;
  pending: boolean;
  onConfirm: () => void;
  onBack: () => void;
}

/** Antes de guardar otro día de corte en una tarjeta con pagos: qué cambia en el próximo extracto. Solo presentación. */
export function CutChangeConfirm({ preview, cutDay, today, pending, onConfirm, onBack }: Props) {
  const { before, after, movedFees } = preview;
  const feeWarning = feeImpactText(preview.feeImpact);
  const hidden = movedFees.length - SHOWN_FEES;
  return (
    <section className={`${ui.card} ${ui.stack}`} aria-label="Confirmar el nuevo día de corte">
      <h2 className={styles.title}>Cortar el día {cutDay}</h2>
      <p className={styles.lead}>Los extractos que ya cortaron no cambian. Desde hoy la tarjeta corta el día {cutDay}.</p>
      <ul className={styles.facts}>
        <li>
          <span className={styles.label}>Periodo</span>
          Próximo extracto: {periodText(after, today)} (antes {periodText(before, today)}). Se paga el {formatDueDate(after.dueDate, today)}.
        </li>
        <li>
          <span className={styles.label}>Pago mínimo si no pagas nada más</span>
          {formatMoneyCompact(after.minimumPayment)} (antes {formatMoneyCompact(before.minimumPayment)}). {minimumChangeText(preview)}
        </li>
        {movedFees.length > 0 && (
          <li>
            <span className={styles.label}>Cuotas de manejo</span>
            {movedFees.slice(0, SHOWN_FEES).map((fee) => (
              <span key={fee.month} className={styles.fee}>
                {movedFeeText(fee, today)}
              </span>
            ))}
            {hidden > 0 && `Y ${hidden === 1 ? 'otra más' : `${hidden} más`}.`}
          </li>
        )}
      </ul>
      {feeWarning && <p className={ui.notice}>{feeWarning}</p>}
      <button type="button" className={ui.button} disabled={pending} onClick={onConfirm}>
        {pending ? 'Guardando…' : 'Sí, cambiar el corte'}
      </button>
      <button type="button" className={ui.buttonGhost} disabled={pending} onClick={onBack}>
        Volver
      </button>
    </section>
  );
}
