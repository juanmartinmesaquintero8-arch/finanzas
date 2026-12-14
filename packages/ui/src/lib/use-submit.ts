'use client';

import { useRef, useState } from 'react';
import type { ActionResult } from './action-result';

export const SAVE_FAILED = 'No pudimos guardar. Intenta de nuevo.';

/**
 * Ejecuta una acción de dinero una sola vez: mientras corre, y después si salió bien, ignora más toques.
 * Solo si falla se puede volver a intentar.
 */
export function useSubmit(onDone: (notice?: string) => void) {
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(action: () => Promise<ActionResult>): Promise<void> {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError(null);
    let failure: string | null = null;
    let notice: string | undefined;
    try {
      const result = await action();
      if (result.ok) notice = result.notice;
      else failure = result.error;
    } catch {
      failure = SAVE_FAILED;
    }
    if (failure === null) {
      onDone(notice);
      return;
    }
    running.current = false;
    setPending(false);
    setError(failure);
  }

  return { pending, error, setError, submit };
}
