'use client';

import { useState } from 'react';
import styles from './CreditCards.module.css';
import ui from './ui.module.css';

/**
 * Botón que descarga los recordatorios de pago de una tarjeta. La app no puede saber si se guardó en el calendario:
 * después de tocarlo solo explica qué sigue.
 */
export function PaymentReminder({ cardName, onRemind }: { cardName: string; onRemind: () => void }) {
  const [state, setState] = useState<'idle' | 'downloaded' | 'failed'>('idle');
  const remind = () => {
    try {
      onRemind();
      setState('downloaded');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className={styles.reminder}>
      <button type="button" className={ui.buttonGhost} aria-label={`Recordarme el pago de ${cardName}`} onClick={remind}>
        Recordarme el pago
      </button>
      {/* Siempre presente: un lector de pantalla solo anuncia lo que cambia dentro de una zona que ya existía. */}
      <div role="status">
        {state === 'downloaded' && (
          <p className={styles.reminderText}>
            Abre el archivo que se descargó y guárdalo en tu calendario: son tres recordatorios. Si cambia el día de pago o lo descargas otra vez, borra primero los tres anteriores.
          </p>
        )}
      </div>
      {state === 'failed' && (
        <p role="alert" className={`${ui.alert} ${styles.reminderText}`}>
          No pudimos crear el recordatorio. Intenta de nuevo.
        </p>
      )}
    </div>
  );
}
