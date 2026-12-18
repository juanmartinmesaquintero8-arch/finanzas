import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { expectNoViolations, watchViolations } from './csp-watch';

test('aviso de pago: sin conexión avisa en Inicio, descarga el recordatorio y desaparece al pagar', async ({ page, context }, testInfo) => {
  // El manejo de la tarjeta de ejemplo ($18.000) vence el 15 de abril: faltan 3 días.
  await page.clock.setFixedTime(new Date('2026-04-12T12:00:00-05:00'));
  const consoleErrors = await watchViolations(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Ver con datos de ejemplo' }).click();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();

  // 1) El aviso, con el mismo pago mínimo de la tarjeta.
  const banner = page.getByRole('region', { name: 'Pagos de tarjeta' });
  await expect(banner).toContainText('Visa de ejemplo vence en 3 días');
  await expect(banner).toContainText('Pago mínimo $18.000');
  const pay = banner.getByRole('link', { name: 'Pagar tarjeta Visa de ejemplo' });
  expect((await pay.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // 2) El recordatorio: se descarga sin internet y trae lo que un calendario necesita, sin montos.
  await page.goto('programados/?tipo=tarjetas');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Recordarme el pago de Visa de ejemplo' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('recordatorio-pago-visa-de-ejemplo.ics');
  const file = testInfo.outputPath('recordatorio.ics');
  await download.saveAs(file);
  const ics = await readFile(file, 'utf8');
  expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n[\s\S]*END:VCALENDAR\r\n$/);
  // Tres eventos, cada uno en su día: hay calendarios que no respetan los avisos de dentro del evento.
  const values = (key: string) => ics.split('\r\n').filter((l) => l.startsWith(`${key}:`)).map((l) => l.slice(key.length + 1));
  expect(values('DTSTAMP')).toEqual(Array(3).fill('20260412T170000Z'));
  expect(values('DTSTART')).toEqual(['20260510T090000', '20260414T090000', '20260415T090000']); // El de 5 días antes ya pasó este mes.
  expect(values('RRULE')).toEqual([10, 14, 15].map((day) => `FREQ=MONTHLY;BYMONTHDAY=${day}`));
  expect(values('SUMMARY')).toEqual(['En 5 días vence el pago de Visa de ejemplo', 'Mañana vence el pago de Visa de ejemplo', 'Hoy es el último día para pagar Visa de ejemplo']);
  expect(ics).not.toMatch(/\$|18[.,]?000/);
  await expect(page.getByText(/^Abre el archivo que se descargó y guárdalo en tu calendario: son tres recordatorios\./)).toBeVisible();

  // 3) Desde el aviso se llega directo a pagar esa tarjeta; la dirección queda limpia.
  await page.goto('./');
  await pay.click();
  await expect(page.getByRole('form', { name: 'Pagar tarjeta Visa de ejemplo' })).toBeFocused();
  await page.getByLabel('¿Cuánto pagaste?').fill('18000');
  await expect(page).toHaveURL(/\/programados\/?\?tipo=tarjetas$/);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Sí, registrar el pago' }).click();
  await expect(page.getByText('Pago registrado.')).toBeVisible();

  // 4) Pagado el mínimo, Inicio ya no avisa; tampoco cuando pasa la fecha.
  await page.goto('./');
  await expect(page.getByText('Saldo Real Disponible')).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2026-04-16T12:00:00-05:00'));
  await page.reload();
  await expect(page.getByText('Saldo Real Disponible')).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expectNoViolations(page, consoleErrors);
});
