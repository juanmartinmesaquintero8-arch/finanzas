import { describe, expect, it, vi } from 'vitest';
import { downloadFile } from './download-file';

describe('downloadFile', () => {
  it('descarga el texto con su nombre y su tipo, y libera el archivo temporal', async () => {
    const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() } as unknown as HTMLAnchorElement;
    const doc = { createElement: vi.fn().mockReturnValue(anchor), body: { append: vi.fn() } } as unknown as Document;
    const url = { createObjectURL: vi.fn().mockReturnValue('blob:x'), revokeObjectURL: vi.fn() };

    downloadFile({ text: 'BEGIN:VCALENDAR', fileName: 'pago.ics' }, 'text/calendar;charset=utf-8', { doc, url });

    expect(anchor).toMatchObject({ href: 'blob:x', download: 'pago.ics' });
    expect(anchor.click).toHaveBeenCalledOnce();
    const blob = url.createObjectURL.mock.calls[0]![0] as Blob;
    expect(blob.type).toBe('text/calendar;charset=utf-8');
    expect(blob.size).toBe(15);
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it('avisa si el navegador no puede descargar', () => {
    expect(() => downloadFile({ text: 'x', fileName: 'x.ics' }, 'text/calendar', {})).toThrow('No se pudo guardar el archivo en este navegador.');
  });
});
