import { downloadFile, type DownloadEnv } from './download-file';

export type DeliveryResult = 'shared' | 'downloaded' | 'cancelled';

interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
}

interface DeliveryEnv extends DownloadEnv {
  nav?: ShareNavigator;
}

const JSON_TYPE = 'application/json';

/**
 * Entrega el archivo de la copia: primero con la hoja de compartir del teléfono (WhatsApp, Drive, correo);
 * si no se puede compartir un archivo, lo descarga. Si la persona cierra la hoja, no cuenta como copia hecha.
 */
export async function deliverBackup(
  backup: { text: string; fileName: string },
  env: DeliveryEnv = {
    nav: typeof navigator === 'undefined' ? undefined : navigator,
    doc: typeof document === 'undefined' ? undefined : document,
    url: typeof URL === 'undefined' ? undefined : URL,
  },
): Promise<DeliveryResult> {
  const { nav, doc, url } = env;
  const file = new File([backup.text], backup.fileName, { type: JSON_TYPE });
  const data: ShareData = { files: [file], title: 'Copia de seguridad de Mis Finanzas', text: 'Mi copia de seguridad de Mis Finanzas' };

  if (nav?.share && nav.canShare?.(data)) {
    try {
      await nav.share(data);
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      // Cualquier otro fallo: se intenta la descarga normal.
    }
  }
  downloadFile(backup, JSON_TYPE, { doc, url });
  return 'downloaded';
}
