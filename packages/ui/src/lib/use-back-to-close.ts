import { useEffect, useRef } from 'react';

/**
 * Una vista abierta sobre la pantalla se cierra también con el «atrás» del celular, en vez de salir de la pantalla.
 * Al abrir (`enter`) se agrega un paso al historial con la misma dirección; volver atrás, con el botón del celular o
 * con `leave`, lo quita y llama `onClose`.
 */
export function useBackToClose(open: boolean, onClose: () => void): { enter: () => void; leave: () => void } {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onBack = () => close.current();
    window.addEventListener('popstate', onBack);
    return () => window.removeEventListener('popstate', onBack);
  }, [open]);
  // Volver atrás no es inmediato: sin esto, un segundo toque retrocedería otro paso y saldría de la pantalla.
  const leaving = useRef(false);
  return {
    enter: () => {
      leaving.current = false;
      // Se conserva el estado que guarda el enrutador: sin él, volver atrás recargaría la página.
      window.history.pushState(window.history.state, '');
    },
    leave: () => {
      if (leaving.current) return;
      leaving.current = true;
      window.history.back();
    },
  };
}
