'use client';

import { useEffect, useState } from 'react';
import { useServices } from './services-provider';

/** El día de hoy. La app puede quedar abierta varios días en segundo plano: se revisa cada vez que vuelve a la vista. */
export function useToday(): string {
  const services = useServices();
  const [today, setToday] = useState(() => services.today());
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') setToday(services.today());
    };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [services]);
  return today;
}
