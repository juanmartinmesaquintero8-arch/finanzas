export interface DownloadEnv {
  doc?: Pick<Document, 'createElement'> & { body: Pick<HTMLElement, 'append'> };
  url?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
}

const browserEnv = (): DownloadEnv => ({
  doc: typeof document === 'undefined' ? undefined : document,
  url: typeof URL === 'undefined' ? undefined : URL,
});

/** Guarda un texto en las descargas del celular. Se arma en el propio navegador: funciona sin internet. */
export function downloadFile(file: { text: string; fileName: string }, type: string, { doc, url }: DownloadEnv = browserEnv()): void {
  if (!doc || !url) throw new Error('No se pudo guardar el archivo en este navegador.');
  const href = url.createObjectURL(new Blob([file.text], { type }));
  const link = doc.createElement('a');
  link.href = href;
  link.download = file.fileName;
  doc.body.append(link);
  link.click();
  link.remove();
  url.revokeObjectURL(href);
}
