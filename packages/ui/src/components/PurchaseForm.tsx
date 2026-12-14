'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { feeImpactText, installmentsOf, purchaseSummary, validatePurchaseForm, type CardsApi, type PurchaseFormValues } from '../lib/cards';
import { formatDueDate, formatGroupedDigits, formatMoneyCompact } from '../lib/format';
import type { CardView, PurchaseInput, PurchaseView } from '../lib/types';
import { SAVE_FAILED, useSubmit } from '../lib/use-submit';
import type { FieldErrors } from '../lib/validation';
import { ChipGroup } from './ChipGroup';
import styles from './CreditCards.module.css';
import form from './Form.module.css';
import ui from './ui.module.css';

const INSTALLMENT_OPTIONS = ['1', '3', '6', '12', '24', '36', 'Otro'].map((v) => ({ value: v, label: v }));
const PREVIEW_ROWS = 3;
/** Lo que suele cobrar el banco por un avance; se puede cambiar. */
const USUAL_COMMISSION = '5000';
const CARD_GONE = 'No encontramos esta tarjeta. Cierra el formulario y revisa tus tarjetas.';

interface Props {
  cards: CardView[];
  today: string;
  api: CardsApi;
  initialCardId?: string;
  /** Si se pasa, edita esta compra. */
  purchase?: PurchaseView;
  onDone: (notice?: string) => void;
  onCancel: () => void;
}

function initialChoice(purchase?: PurchaseView): string {
  if (!purchase) return '1';
  return INSTALLMENT_OPTIONS.some((o) => o.value === String(purchase.installments)) ? String(purchase.installments) : 'Otro';
}

export function PurchaseForm({ cards, today, api, initialCardId, purchase, onDone, onCancel }: Props) {
  const savedCommission = purchase && BigInt(purchase.commission) > 0n ? purchase.commission : null;
  const [cardId, setCardId] = useState(purchase?.cardId ?? initialCardId ?? (cards.length === 1 ? cards[0]!.id : ''));
  const [description, setDescription] = useState(purchase?.description ?? '');
  const [amountText, setAmountText] = useState(purchase ? formatGroupedDigits(purchase.amount) : '');
  const [choice, setChoice] = useState(initialChoice(purchase));
  const [otherText, setOtherText] = useState(purchase ? String(purchase.installments) : '');
  const [purchaseDate, setPurchaseDate] = useState(purchase?.purchaseDate ?? today);
  const [editedFirstDue, setEditedFirstDue] = useState<string | null>(purchase?.firstDueDate ?? null);
  const [category, setCategory] = useState(purchase?.category ?? '');
  const [paidText, setPaidText] = useState('');
  const [interestOverride, setInterestOverride] = useState<boolean | null>(purchase ? purchase.monthlyRatePpm === 0 : null);
  const [isAdvance, setIsAdvance] = useState(savedCommission !== null);
  const [commissionText, setCommissionText] = useState(formatGroupedDigits(savedCommission ?? USUAL_COMMISSION));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ input: PurchaseInput; warning: string | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { pending, error, setError, submit } = useSubmit(onDone);

  const card = cards.find((c) => c.id === cardId);
  const firstDueDate = editedFirstDue ?? (card ? api.suggestFirstDueDate(card, purchaseDate) : null) ?? '';
  const installments = installmentsOf(choice, otherText);
  const withoutInterest = !!card?.chargesInterest && (interestOverride ?? installments === 1);
  const values: PurchaseFormValues = {
    cardId, description, amountText, installmentsChoice: choice, otherInstallmentsText: otherText, purchaseDate, firstDueDate, category, paidText, withoutInterest, isAdvance, commissionText,
  };

  // Cada revisión lleva un turno: si cambia un dato antes de que termine, se descarta.
  const latest = useRef(0);
  const draft = JSON.stringify(values);
  useEffect(() => {
    latest.current++;
    setChecking(false);
  }, [draft]);

  // Se calcula de la tarjeta que tiene esta ventana, que se pone al día con cada cambio hecho en ella. Al guardar se lee
  // la de la base: si otra ventana cambió la tasa, la compra se guarda con la nueva.
  const previewed = useMemo(() => (confirming && card ? api.previewPurchase(card, confirming.input, purchase) : null), [api, card, confirming, purchase]);

  // Si la tarjeta cambió y ya no se puede calcular, no hay qué confirmar: se vuelve al formulario con el motivo.
  const failure = confirming && !previewed?.ok ? (previewed?.error ?? CARD_GONE) : null;
  useEffect(() => {
    if (failure === null) return;
    setError(null);
    setFormError(failure);
    setConfirming(null);
  }, [failure, setError]);

  // Quien usa lector de pantalla oye el resumen al abrirse; al volver, se sigue en el monto.
  const isConfirming = confirming !== null && failure === null;
  const wasConfirming = useRef(false);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isConfirming) summaryRef.current?.focus();
    else if (wasConfirming.current) amountRef.current?.focus();
    wasConfirming.current = isConfirming;
  }, [isConfirming]);

  // Al no pasar la validación, el foco va al primer campo con error, aunque haya quedado fuera de la vista.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    const chip = field?.querySelector<HTMLElement>('[role="radio"]');
    (chip ?? field)?.focus();
  }, [errors]);

  const errorProps = (field: string) => (errors[field] ? { 'aria-invalid': true, 'aria-describedby': `cp-${field}-error` } : {});
  const errorText = (field: string) =>
    errors[field] && (
      <p id={`cp-${field}-error`} className={ui.error}>
        {errors[field]}
      </p>
    );

  function save(input: PurchaseInput) {
    void submit(() => (purchase ? api.updatePurchase(purchase.id, input) : api.addPurchase(input)));
  }

  function handleLockedSubmit(e: FormEvent) {
    e.preventDefault();
    if (!purchase) return;
    if (!description.trim()) {
      setErrors({ description: 'Escribe qué compraste.' });
      return;
    }
    setErrors({});
    save({
      cardId: purchase.cardId,
      description: description.trim(),
      amount: purchase.amount,
      installments: purchase.installments,
      purchaseDate: purchase.purchaseDate,
      firstDueDate: purchase.firstDueDate,
      category: category.trim(),
      paidInstallments: purchase.paidInstallments,
      withoutInterest: purchase.monthlyRatePpm === 0,
      commission: purchase.commission,
    });
  }

  /** Editar: ¿cambia alguna cifra o fecha, o solo los textos? */
  function changesNumbers(input: PurchaseInput, p: PurchaseView): boolean {
    return (
      input.amount !== p.amount ||
      input.installments !== p.installments ||
      input.purchaseDate !== p.purchaseDate ||
      input.firstDueDate !== p.firstDueDate ||
      (input.paidInstallments ?? 0) !== p.paidInstallments ||
      input.commission !== p.commission ||
      (!!card?.chargesInterest && !!input.withoutInterest !== (p.monthlyRatePpm === 0))
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setError(null);
    // Va antes que los campos: sin la tarjeta tampoco hay fecha sugerida, y ese error taparía el motivo.
    if (cardId && !card) {
      setErrors({});
      setFormError(CARD_GONE);
      return;
    }
    const result = validatePurchaseForm(values);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    // Al editar, la comisión va siempre: sin enviarla se conservaría la guardada, así que '0' la quita.
    const input: PurchaseInput = purchase ? { ...result.value, commission: result.value.commission ?? '0' } : result.value;
    // Editar solo textos no toca ninguna cifra: se guarda directo.
    if (purchase && !changesNumbers(input, purchase)) {
      save(input);
      return;
    }
    const checked = api.previewPurchase(card!, input, purchase);
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    let warning: string | null = null;
    if (purchase) {
      const ticket = ++latest.current;
      setChecking(true);
      const impact = await api.purchaseChangeImpact(purchase.id, input).catch(() => null);
      if (ticket !== latest.current) return;
      setChecking(false);
      if (!impact) {
        setFormError(SAVE_FAILED);
        return;
      }
      warning = feeImpactText(impact);
    }
    setShowAll(false);
    setConfirming({ input, warning });
  }

  if (confirming && previewed?.ok) {
    const { input, warning } = confirming;
    const { preview } = previewed;
    const rows = showAll ? preview.installments : preview.installments.slice(0, PREVIEW_ROWS);
    const hasInterest = BigInt(preview.totalInterest) > 0n;
    return (
      <section className={`${ui.card} ${ui.stack} ${styles.tall}`} aria-label="Confirmar compra">
        <p ref={summaryRef} tabIndex={-1} className={styles.summary}>{purchaseSummary(preview, today)}</p>
        {rows.length > 0 && (
          <ul className={styles.previewList}>
            {rows.map((i) => (
              <li key={i.number} className={styles.previewRow}>
                <span>
                  Cuota {i.number} · {formatDueDate(i.dueDate, today)}
                </span>
                <span className={styles.figure}>{formatMoneyCompact(i.capital)}</span>
              </li>
            ))}
          </ul>
        )}
        {preview.installments.length > PREVIEW_ROWS && (
          <button type="button" className={ui.buttonGhost} onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Ver menos' : `Ver las ${preview.installments.length}`}
          </button>
        )}
        {hasInterest && <p className={styles.help}>Es un estimado: tu banco puede calcular un poco distinto.</p>}
        {warning && <p className={styles.warning}>{warning}</p>}
        {error && (
          <p role="alert" className={ui.alert}>
            {error}
          </p>
        )}
        <button type="button" className={ui.button} disabled={pending} onClick={() => save(input)}>
          {pending ? 'Guardando…' : 'Sí, guardar la compra'}
        </button>
        <button type="button" className={ui.buttonGhost} disabled={pending} onClick={() => setConfirming(null)}>
          Corregir
        </button>
      </section>
    );
  }

  const textFields = (
    <>
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cp-description">
          Qué compraste
        </label>
        <input id="cp-description" className={ui.input} maxLength={160} autoComplete="off" value={description} {...errorProps('description')} onChange={(e) => setDescription(e.target.value)} />
        {errorText('description')}
      </div>
    </>
  );
  const categoryField = (
    <div className={ui.field}>
      <label className={ui.label} htmlFor="cp-category">
        Categoría (opcional)
      </label>
      <input id="cp-category" className={ui.input} maxLength={60} autoComplete="off" value={category} onChange={(e) => setCategory(e.target.value)} />
    </div>
  );
  const buttons = (
    <>
      {(error || formError) && (
        <p role="alert" className={ui.alert}>
          {error ?? formError}
        </p>
      )}
      <button type="submit" className={ui.button} disabled={pending || checking}>
        {pending ? 'Guardando…' : purchase ? 'Guardar cambios' : 'Continuar'}
      </button>
      <button type="button" className={ui.buttonGhost} onClick={onCancel}>
        Cancelar
      </button>
    </>
  );

  if (purchase?.locked) {
    return (
      <form className={`${ui.card} ${form.form} ${styles.tall}`} ref={formRef} onSubmit={handleLockedSubmit} noValidate>
        <p className={styles.help}>
          Esta compra ya tiene pagos: solo puedes cambiar la descripción y la categoría. {savedCommission ? `El monto, las cuotas, las fechas y la comisión de ${formatMoneyCompact(savedCommission)}` : 'El monto, las cuotas y las fechas'} quedan como están.
        </p>
        {textFields}
        {categoryField}
        {buttons}
      </form>
    );
  }

  return (
    <form className={`${ui.card} ${form.form} ${styles.tall}`} ref={formRef} onSubmit={handleSubmit} noValidate>
      {!purchase && <ChipGroup label="Tarjeta" options={cards.map((c) => ({ value: c.id, label: c.name }))} value={cardId} onChange={setCardId} error={errors.card} />}
      {textFields}
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cp-amount">
          Monto
        </label>
        <input ref={amountRef} id="cp-amount" className={ui.input} inputMode="numeric" autoComplete="off" placeholder="$ 0" value={amountText} {...errorProps('amount')} onChange={(e) => setAmountText(formatGroupedDigits(e.target.value))} />
        {errorText('amount')}
      </div>
      <ChipGroup label="Número de cuotas" options={INSTALLMENT_OPTIONS} value={choice} onChange={setChoice} />
      {choice === 'Otro' && (
        <div className={ui.field}>
          <label className={ui.label} htmlFor="cp-other">
            ¿Cuántas cuotas?
          </label>
          <input id="cp-other" className={ui.input} inputMode="numeric" maxLength={2} autoComplete="off" placeholder="1 a 72" value={otherText} {...errorProps('installments')} onChange={(e) => setOtherText(e.target.value.replace(/\D/g, ''))} />
          {errorText('installments')}
        </div>
      )}
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cp-date">
          Fecha de la compra
        </label>
        <input id="cp-date" type="date" className={ui.input} value={purchaseDate} {...errorProps('purchaseDate')} onChange={(e) => setPurchaseDate(e.target.value)} />
        {errorText('purchaseDate')}
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cp-first">
          Primera cuota
        </label>
        <input id="cp-first" type="date" className={ui.input} value={firstDueDate} {...errorProps('firstDueDate')} onChange={(e) => setEditedFirstDue(e.target.value)} />
        {errorText('firstDueDate')}
      </div>
      {categoryField}
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cp-paid">
          Cuotas ya pagadas (opcional)
        </label>
        <input id="cp-paid" className={ui.input} inputMode="numeric" maxLength={2} autoComplete="off" placeholder="0" value={paidText} {...errorProps('paid')} onChange={(e) => setPaidText(e.target.value.replace(/\D/g, ''))} />
        <p className={styles.help}>Si la compra es de antes, pon cuántas cuotas ya pagaste. No se crean movimientos.</p>
        {errorText('paid')}
      </div>
      {card?.chargesInterest && (
        <label className={styles.switch}>
          <span>Esta compra me la dieron sin intereses</span>
          <input type="checkbox" role="switch" checked={withoutInterest} onChange={(e) => setInterestOverride(e.target.checked)} />
        </label>
      )}
      <label className={styles.switch}>
        <span>Es un avance</span>
        <input type="checkbox" role="switch" checked={isAdvance} onChange={(e) => setIsAdvance(e.target.checked)} />
      </label>
      {isAdvance && (
        <div className={ui.field}>
          <label className={ui.label} htmlFor="cp-commission">
            Comisión del avance
          </label>
          <input
            id="cp-commission"
            className={ui.input}
            inputMode="numeric"
            autoComplete="off"
            placeholder="$ 0"
            value={commissionText}
            {...errorProps('commission')}
            onChange={(e) => setCommissionText(formatGroupedDigits(e.target.value))}
          />
          {errorText('commission')}
        </div>
      )}
      {buttons}
    </form>
  );
}
