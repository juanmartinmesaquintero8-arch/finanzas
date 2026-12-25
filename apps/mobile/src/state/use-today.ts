'use client';

import { useEffect, useState } from 'react';
import { useServices } from './services-provider';

const MINUTE_MS = 60_000;

/**
 * El día de hoy. La app puede quedar abierta varios días en segundo plano, o a la vista cuando pasa la medianoche:
 * se revisa cada vez que vuelve a la vista y cada minuto. Solo vuelve a dibujar cuando el día cambia.
 */
export function useToday(): string {
  const services = useServices();
  const [today, setToday] = useState(() => services.today());
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') setToday(services.today());
    };
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, MINUTE_MS);
    return () => {
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    };
  }, [services]);
  return today;
}
