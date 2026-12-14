'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { advanceLine, CARD_CHANGED, newPaymentId, purchaseSplit, type CardsApi } from '../lib/cards';
import { formatDueDate, formatGroupedDigits, formatMoneyCompact, formatMonthLong, parseAmountInput } from '../lib/format';
import type { Account, CardPaymentPreview, CardPaymentPreviewInput, CardPaymentPreviewResult, CardView } from '../lib/types';
import { useSubmit } from '../lib/use-submit';
import { ChipGroup } from './ChipGroup';
import styles from './CreditCards.module.css';
import form from './Form.module.css';
import ui from './ui.module.css';

const money = formatMoneyCompact;
const FAILED: CardPaymentPreviewResult = { ok: false, error: 'No pudimos calcular el pago. Intenta de nuevo.' };
const PAID = 'Pago registrado.';

interface Props {
  card: CardView;
  accounts: Account[];
  today: string;
  api: CardsApi;
  onDone: (notice?: string) => void;
  onCancel: () => void;
}

interface Review {
  input: CardPaymentPreviewInput;
  preview: CardPaymentPreview;
}

/** Qué opción llenó el monto: las del extracto o un valor escrito a mano. */
type Choice = 'minimum' | 'total' | 'other';

/**
 * Un pago por tarjeta, como el del extracto: primero el monto, la cuenta y la fecha; después el desglose
 * que calcula el servicio, y se guarda exactamente ese desglose (con su firma). Sólo presentación.
 */
export function CardPaymentForm({ card, accounts, today, api, onDone, onCancel }: Props) {
  // Se crea al abrir: si el mismo pago llega dos veces, el servicio no lo registra otra vez.
  const [paymentId, setPaymentId] = useState(newPaymentId);
  const [amountText, setAmountText] = useState('');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [accountId, setAccountId] = useState(accounts.some((a) => a.id === card.paymentAccountId) ? card.paymentAccountId : '');
  const [paidOn, setPaidOn] = useState(today);
  const [shortcuts, setShortcuts] = useState<{ minimum: string; total: string } | null>(null);
  // Cuenta las veces que la tarjeta cambió con el formulario abierto: cada una pide de nuevo los valores de las opciones.
  const [cardChanges, setCardChanges] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  // Cada cálculo lleva un turno: si el monto, la cuenta o la fecha cambian antes de que llegue, se descarta.
  const latest = useRef(0);
  const amountRef = useRef<HTMLInputElement>(null);
  const backToForm = useRef(false);
  const errorId = useId();
  const { pending, error, setError, submit } = useSubmit((notice) => {
    setPaymentId(newPaymentId());
    onDone(notice ?? PAID);
  });

  // Los valores dependen del día del pago: el mínimo y el total cambian con la fecha.
  useEffect(() => {
    let active = true;
    setShortcuts(null);
    if (!paidOn) return undefined;
    api.paymentShortcuts(card.id, paidOn).then(
      (r) => active && setShortcuts(r.ok ? { minimum: r.thisMonth, total: r.max } : null),
      () => active && setShortcuts(null),
    );
    return () => {
      active = false;
    };
  }, [api, card.id, paidOn, cardChanges]);

  // Al volver del desglose, se sigue escribiendo en el monto.
  useEffect(() => {
    if (review === null && backToForm.current) {
      backToForm.current = false;
      amountRef.current?.focus();
    }
  }, [review]);

  const preview = (input: CardPaymentPreviewInput) => api.previewCardPayment(card.id, input).catch(() => FAILED);

  /** Cambió algo del pago: ni el aviso ni el cálculo que esté en camino valen ya. */
  function edited() {
    latest.current++;
    setChecking(false);
    setFormError(null);
  }

  function changeAmount(text: string, from: Choice) {
    edited();
    setAmountText(text);
    setChoice(from);
  }

  function changeAccount(id: string) {
    edited();
    setAccountId(id);
  }

  function changeDate(day: string) {
    edited();
    setPaidOn(day);
  }

  function chooseOther() {
    changeAmount('', 'other');
    amountRef.current?.focus();
  }

  async function handleContinue(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setError(null);
    if (!accountId || !paidOn) {
      setFormError('Elige la cuenta y la fecha del pago.');
      return;
    }
    const input: CardPaymentPreviewInput = { amount: parseAmountInput(amountText) ?? '0', paidOn, fromAccountId: accountId };
    const ticket = ++latest.current;
    setChecking(true);
    const result = await preview(input);
    if (ticket !== latest.current) return;
    setChecking(false);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setReview({ input, preview: result.preview });
  }

  /** Si la tarjeta cambió, se muestra el desglose nuevo (con el aviso) en lugar del viejo. */
  async function recalculate(input: CardPaymentPreviewInput) {
    setCardChanges((n) => n + 1);
    const result = await preview(input);
    if (result.ok) setReview({ input, preview: result.preview });
    else {
      setFormError(result.error);
      back();
    }
  }

  function confirm() {
    if (!review) return;
    const { input, preview: shown } = review;
    void submit(async () => {
      const result = await api.payCard(card.id, { ...input, paymentId, expected: shown.signature });
      if (!result.ok && result.error === CARD_CHANGED) await recalculate(input);
      return result;
    });
  }

  function back() {
    backToForm.current = true;
    setReview(null);
  }

  function cancel() {
    setPaymentId(newPaymentId());
    onCancel();
  }

  if (review) return <Breakdown preview={review.preview} today={today} pending={pending} error={error} onConfirm={confirm} onBack={back} />;

  const minimum = shortcuts && BigInt(shortcuts.minimum) > 0n ? shortcuts.minimum : null;
  const total = shortcuts && BigInt(shortcuts.total) > 0n ? shortcuts.total : null;
  // Se ve elegida solo mientras el monto sea el suyo: al cambiar la fecha, el valor de la opción puede ser otro.
  const isChosen = (option: Choice, amount: string) => choice === option && parseAmountInput(amountText) === amount;
  return (
    <form className={`${ui.card} ${form.form} ${styles.tall}`} onSubmit={handleContinue} noValidate aria-label={`Pagar tarjeta ${card.name}`}>
      <div className={styles.head}>
        <h2 className={styles.name}>{card.name}</h2>
        <p className={styles.next}>Debes en total {money(card.debt)}</p>
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cpay-amount">
          ¿Cuánto pagaste?
        </label>
        <input
          ref={amountRef}
          id="cpay-amount"
          className={ui.input}
          inputMode="numeric"
          autoComplete="off"
          placeholder="$ 0"
          value={amountText}
          aria-invalid={formError ? 'true' : undefined}
          aria-describedby={formError ? errorId : undefined}
          onChange={(e) => changeAmount(formatGroupedDigits(e.target.value), 'other')}
        />
        {total && (
          <div role="group" aria-label="Opciones de pago" className={`${ui.chips} ${styles.shortcuts}`}>
            {minimum && <AmountChip label="Pago mínimo" amount={minimum} chosen={isChosen('minimum', minimum)} onPick={(text) => changeAmount(text, 'minimum')} />}
            <AmountChip label="Pago total" amount={total} chosen={isChosen('total', total)} onPick={(text) => changeAmount(text, 'total')} />
            <button type="button" className={`${ui.chip} ${styles.shortcut}`} aria-pressed={choice === 'other'} onClick={chooseOther}>
              Otro valor
            </button>
          </div>
        )}
      </div>
      <ChipGroup label="Se pagó desde" options={accounts.map((a) => ({ value: a.id, label: a.name }))} value={accountId} onChange={changeAccount} />
      <div className={ui.field}>
        <label className={ui.label} htmlFor="cpay-date">
          Fecha del pago
        </label>
        <input id="cpay-date" type="date" className={ui.input} max={today} value={paidOn} onChange={(e) => changeDate(e.target.value)} />
      </div>
      {formError && (
        <p id={errorId} role="alert" className={ui.alert}>
          {formError}
        </p>
      )}
      <button type="submit" className={ui.button} disabled={checking}>
        {checking ? 'Calculando…' : 'Continuar'}
      </button>
      <button type="button" className={ui.buttonGhost} onClick={cancel}>
        Cancelar
      </button>
    </form>
  );
}

function AmountChip({ label, amount, chosen, onPick }: { label: string; amount: string; chosen: boolean; onPick: (text: string) => void }) {
  return (
    <button type="button" className={`${ui.chip} ${styles.shortcut}`} aria-pressed={chosen} onClick={() => onPick(formatGroupedDigits(amount))}>
      <span>{label}</span>
      <span className={styles.shortcutAmount}>{money(amount)}</span>
    </button>
  );
}

function Breakdown({ preview, today, pending, error, onConfirm, onBack }: {
  preview: CardPaymentPreview;
  today: string;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // Quien usa lector de pantalla oye primero el total del desglose.
  useEffect(() => heading.current?.focus(), []);
  const purchases = preview.purchases.flatMap((p) => {
    const split = purchaseSplit(p);
    return split ? [{ id: p.purchaseId, ...split }] : [];
  });
  const advance = advanceLine(preview, today);
  return (
    <section className={`${ui.card} ${ui.stack} ${styles.tall}`} aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className={styles.reviewTitle}>
        Así se reparte tu pago de {money(preview.total)}
      </h2>
      {preview.fees.length + purchases.length > 0 && (
        <ul className={styles.previewList}>
          {preview.fees.map((f) => (
            <li key={f.month} className={styles.splitRow}>
              <strong>Manejo {formatMonthLong(f.month)}:</strong> {money(f.amount)}
            </li>
          ))}
          {purchases.map((p) => (
            <li key={p.id} className={styles.splitRow}>
              <strong>{p.label}</strong> {p.text}
            </li>
          ))}
        </ul>
      )}
      {advance && <p className={`${styles.summary} ${styles.advance}`}>{advance}</p>}
      {BigInt(preview.pending) > 0n && <p className={styles.warning}>Queda vencido {money(preview.pending)}. Sigue vencido y el interés del próximo mes sube un poco.</p>}
      {preview.dueSoon && (
        <p className={styles.warning}>
          Te faltan {money(preview.dueSoon.amount)} que vencen el {formatDueDate(preview.dueSoon.dueDate, today)}. Si no los pagas antes, quedan vencidos y el interés del próximo mes sube un poco.
        </p>
      )}
      {error && (
        <p role="alert" className={ui.alert}>
          {error}
        </p>
      )}
      <button type="button" className={ui.button} disabled={pending} onClick={onConfirm}>
        {pending ? 'Guardando…' : 'Sí, registrar el pago'}
      </button>
      <button type="button" className={ui.buttonGhost} disabled={pending} onClick={onBack}>
        Corregir
      </button>
    </section>
  );
}
