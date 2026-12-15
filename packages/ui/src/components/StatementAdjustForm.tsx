'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { validateAdjustmentForm, type CardsApi } from '../lib/cards';
import { addDays, formatDueDate, formatGroupedDigits, formatMoneyCompact } from '../lib/format';
import type { AdjustmentInput, AdjustmentPreview, CardView, PurchaseView } from '../lib/types';
import { SAVE_FAILED, useSubmit } from '../lib/use-submit';
import type { FieldErrors } from '../lib/validation';
import styles from './CreditCards.module.css';
import form from './Form.module.css';
import ui from './ui.module.css';

/** El mes siguiente a `dueDate`, en el día de pago de la tarjeta (o el último del mes si ese día no existe). */
export function followingDueDate(dueDate: string, dueDay: number): string {
  const [y, m] = dueDate.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(dueDay, last))).toISOString().slice(0, 10);
}

interface Props {
  card: CardView;
  purchase: PurchaseView;
  today: string;
  api: CardsApi;
  onDone: (notice?: string) => void;
  onCancel: () => void;
}

/**
 * Cuadrar una compra con el extracto: se copian del banco lo que cobra este extracto y lo que queda,
 * se ve qué cambia en el pago mínimo y en la deuda, y solo entonces se guarda. No mueve plata.
 */
export function StatementAdjustForm({ card, purchase, today, api, onDone, onCancel }: Props) {
  // Del servicio, al abrir: es la misma fecha límite con que se guardará, aunque la lista se haya cargado ayer.
  const [dueDate] = useState(() => api.statementDueDate(card.dueDay));
  const [capitalText, setCapitalText] = useState('');
  const [interestText, setInterestText] = useState('');
  const [balanceText, setBalanceText] = useState('');
  const [remainingText, setRemainingText] = useState('');
  const [nextDueDate, setNextDueDate] = useState(() => followingDueDate(dueDate, card.dueDay));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<{ input: AdjustmentInput; preview: AdjustmentPreview } | null>(null);
  const { pending, error, submit } = useSubmit(onDone);
  const id = useId();

  // Al no pasar la validación, el foco va al primer campo con error.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  // Quien usa lector de pantalla oye el título al abrirse la confirmación; al volver, se sigue en el primer campo.
  const heading = useRef<HTMLHeadingElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) heading.current?.focus();
    else if (wasConfirming.current) firstField.current?.focus();
    wasConfirming.current = confirming !== null;
  }, [confirming]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const result = validateAdjustmentForm({ capitalText, interestText, balanceText, remainingText, nextDueDate, dueDate });
    setErrors(result.ok ? {} : result.errors);
    if (!result.ok) return;
    setChecking(true);
    try {
      const previewed = await api.previewAdjustment(purchase.id, result.value);
      if (previewed.ok) setConfirming({ input: result.value, preview: previewed.preview });
      else setFormError(previewed.error);
    } catch {
      setFormError(SAVE_FAILED);
    } finally {
      setChecking(false);
    }
  }

  const due = formatDueDate(dueDate, today);
  if (confirming) {
    const { input, preview } = confirming;
    const money = (v: string) => formatMoneyCompact(v);
    return (
      <section className={`${ui.card} ${ui.stack} ${styles.tall}`} aria-label={`Confirmar cuadre de ${purchase.description}`}>
        <div className={styles.reviewHead}>
          <h2 ref={heading} tabIndex={-1} className={styles.reviewTitle}>
            {`Así queda ${purchase.description} con el extracto`}
          </h2>
          <p className={styles.next}>{`Lo que esta compra suma al extracto del ${formatDueDate(preview.dueDate, today)}`}</p>
        </div>
        <table className={styles.compare}>
          <thead>
            <tr>
              <td />
              <th scope="col">Antes</th>
              <th scope="col">Después</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Al pago mínimo</th>
              <td>{money(preview.before.minimum)}</td>
              <td>{money(preview.after.minimum)}</td>
            </tr>
            <tr>
              <th scope="row">A la deuda</th>
              <td>{money(preview.before.debt)}</td>
              <td>{money(preview.after.debt)}</td>
            </tr>
          </tbody>
        </table>
        <p className={styles.help}>No se mueve plata de ninguna cuenta: solo cambian las cuotas que la app espera de esta compra.</p>
        {error && (
          <p role="alert" className={ui.alert}>
            {error}
          </p>
        )}
        <button type="button" className={ui.button} disabled={pending} onClick={() => void submit(() => api.adjustPurchase(purchase.id, input))}>
          {pending ? 'Guardando…' : 'Sí, cuadrar la compra'}
        </button>
        <button type="button" className={ui.buttonGhost} disabled={pending} onClick={() => setConfirming(null)}>
          Corregir
        </button>
      </section>
    );
  }

  const fieldId = (name: string) => `${id}-${name}`;
  const errorProps = (name: string) => (errors[name] ? { 'aria-invalid': true, 'aria-describedby': fieldId(`${name}-error`) } : {});
  const errorText = (name: string) =>
    errors[name] && (
      <p id={fieldId(`${name}-error`)} className={ui.error}>
        {errors[name]}
      </p>
    );
  const moneyField = (name: string, label: string, value: string, set: (v: string) => void, ref?: typeof firstField) => (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={fieldId(name)}>
        {label}
      </label>
      <input ref={ref} id={fieldId(name)} className={ui.input} inputMode="numeric" autoComplete="off" placeholder="$ 0" value={value} {...errorProps(name)} onChange={(e) => set(formatGroupedDigits(e.target.value))} />
      {errorText(name)}
    </div>
  );

  return (
    <form className={`${ui.card} ${form.form} ${styles.tall}`} ref={formRef} aria-label={`Cuadrar ${purchase.description} con el extracto`} onSubmit={(e) => void handleSubmit(e)} noValidate>
      <div className={styles.reviewHead}>
        <h2 className={styles.reviewTitle}>{`Cuadrar ${purchase.description}`}</h2>
        <p className={styles.next}>{`Fecha límite del extracto: ${due}`}</p>
      </div>
      <p className={styles.help}>Copia los valores de esta compra tal como salen en el extracto de tu banco.</p>
      {moneyField('capital', 'Capital que cobra este extracto', capitalText, setCapitalText, firstField)}
      {moneyField('interest', 'Intereses que cobra este extracto', interestText, setInterestText)}
      {moneyField('balance', 'Saldo que queda después', balanceText, setBalanceText)}
      <div className={ui.field}>
        <label className={ui.label} htmlFor={fieldId('remaining')}>
          Cuotas que faltan
        </label>
        <input id={fieldId('remaining')} className={ui.input} inputMode="numeric" maxLength={2} autoComplete="off" placeholder="0 a 72" value={remainingText} {...errorProps('remaining')} onChange={(e) => setRemainingText(e.target.value.replace(/\D/g, ''))} />
        {errorText('remaining')}
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor={fieldId('nextDueDate')}>
          Fecha de la siguiente cuota
        </label>
        <input id={fieldId('nextDueDate')} type="date" className={ui.input} min={addDays(dueDate, 1)} value={nextDueDate} {...errorProps('nextDueDate')} onChange={(e) => setNextDueDate(e.target.value)} />
        {errorText('nextDueDate')}
      </div>
      {formError && (
        <p role="alert" className={ui.alert}>
          {formError}
        </p>
      )}
      <button type="submit" className={ui.button} disabled={checking}>
        {checking ? 'Calculando…' : 'Ver antes y después'}
      </button>
      <button type="button" className={ui.buttonGhost} onClick={onCancel}>
        Cancelar
      </button>
    </form>
  );
}
