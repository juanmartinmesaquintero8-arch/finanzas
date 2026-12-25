import { expect, type ConsoleMessage, type Page } from '@playwright/test';

/** Lo que el navegador reporta como bloqueado por la política de seguridad (CSP). */
interface Violation {
  directive: string;
  blocked: string;
}

declare global {
  interface Window {
    __cspViolations: Violation[];
  }
}

/**
 * Escucha las violaciones de CSP desde antes de que cargue la página (y en cada recarga), y también
 * todo console.error: un error al arrancar React (por ejemplo por el <meta> que agrega el postbuild)
 * debe hacer fallar la prueba. `isAllowed` es la única excepción y cada caso debe justificarse.
 */
export async function watchViolations(page: Page, isAllowed: (msg: ConsoleMessage) => boolean = () => false): Promise<string[]> {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isAllowed(msg)) consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push({ directive: e.effectiveDirective, blocked: e.blockedURI });
    });
  });
  return consoleErrors;
}

export async function expectNoViolations(page: Page, consoleErrors: string[]): Promise<void> {
  // Los avisos llegan al pedir cada recurso: se espera a que terminen las descargas y las fuentes.
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
  expect(consoleErrors).toEqual([]);
}
