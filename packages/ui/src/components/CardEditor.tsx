'use client';

import { useEffect, useRef, useState } from 'react';
import type { ActionResult } from '../lib/action-result';
import type { CardsApi } from '../lib/cards';
import type { CutChangeApi, CutChangePreview } from '../lib/cut-change';
import type { Account, CardInput, CardView, FeeImpact } from '../lib/types';
import { CardForm } from './CardForm';
import { CutChangeConfirm } from './CutChangeConfirm';

/** Lo que se dice al volver del aviso del corte sin guardar. */
const NOT_SAVED = 'No se guardó: el día de corte sigue como estaba.';

interface Props {
  card: CardView;
  accounts: Account[];
  today: string;
  api: CardsApi & Partial<CutChangeApi>;
  onDone: () => void;
  onCancel: () => void;
}

interface Pending {
  preview: CutChangePreview;
  input: CardInput;
  resolve: (result: ActionResult) => void;
}

/**
 * Edita una tarjeta. Si el día de corte cambia en una tarjeta con pagos, antes de guardar muestra qué cambia
 * (`CutChangeConfirm`); el aviso de manejo del formulario revisa solo lo demás, con el corte de siempre.
 */
export function CardEditor({ card, accounts, today, api, onDone, onCancel }: Props) {
  const previews = useRef(new Map<string, CutChangePreview>());
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const [returnFocus, setReturnFocus] = useState(false);
  // Al volver de la confirmación, el foco regresa al botón con que se pidió guardar.
  // Ese botón sigue deshabilitado hasta que el formulario recibe la respuesta: se espera a que se habilite.
  useEffect(() => {
    if (!returnFocus || pending) return;
    const button = form.current?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!button) return;
    const focus = (): boolean => {
      if (button.disabled) return false;
      button.focus();
      setReturnFocus(false);
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(button, { attributes: true, attributeFilter: ['disabled'] });
    return () => observer.disconnect();
  }, [returnFocus, pending]);
  const keyOf = (input: CardInput) => JSON.stringify(input);
  const cutChanges = (input: CardInput) => !!api.cutChangePreview && card.cutDay !== null && input.cutDay !== undefined && input.cutDay !== card.cutDay;

  async function checkImpact(input: CardInput): Promise<FeeImpact> {
    if (cutChanges(input)) {
      const result = await api.cutChangePreview!(card.id, input);
      if (result.ok && result.preview) {
        previews.current.set(keyOf(input), result.preview);
        return api.cardChangeImpact(card.id, { ...input, cutDay: card.cutDay! });
      }
    }
    return api.cardChangeImpact(card.id, input);
  }

  function submit(input: CardInput): Promise<ActionResult> {
    const preview = previews.current.get(keyOf(input));
    if (!preview) return api.updateCard(card.id, input);
    return new Promise((resolve) => setPending({ preview, input, resolve }));
  }

  async function confirm(p: Pending) {
    setSaving(true);
    const result = await api.updateCard(card.id, p.input).catch((): ActionResult => ({ ok: false, error: NOT_SAVED }));
    setSaving(false);
    setPending(null);
    p.resolve(result);
  }

  function back(p: Pending) {
    previews.current.clear();
    setPending(null);
    setReturnFocus(true);
    p.resolve({ ok: false, error: NOT_SAVED });
  }

  return (
    <>
      {pending && <CutChangeConfirm preview={pending.preview} cutDay={pending.input.cutDay!} today={today} pending={saving} onConfirm={() => void confirm(pending)} onBack={() => back(pending)} />}
      <div ref={form} hidden={pending !== null}>
        <CardForm card={card} accounts={accounts} checkRate={(t, b) => api.checkRate(t, b)} checkImpact={checkImpact} onSubmit={submit} onDone={onDone} onCancel={onCancel} />
      </div>
    </>
  );
}
