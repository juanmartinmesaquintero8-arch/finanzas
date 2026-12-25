import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBackToClose } from './use-back-to-close';

afterEach(() => vi.restoreAllMocks());

it('dos toques seguidos en «Volver» retroceden un solo paso: el segundo no saca de la pantalla', () => {
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
  const { result, rerender } = renderHook(({ open }) => useBackToClose(open, () => undefined), { initialProps: { open: false } });
  act(() => result.current.enter());
  rerender({ open: true });
  result.current.leave();
  result.current.leave();
  expect(back).toHaveBeenCalledTimes(1);
  // Al abrir otra vez, «Volver» funciona de nuevo.
  act(() => result.current.enter());
  result.current.leave();
  expect(back).toHaveBeenCalledTimes(2);
});
