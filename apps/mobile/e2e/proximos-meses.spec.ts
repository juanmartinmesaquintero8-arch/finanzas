import { expect, test } from '@playwright/test';
import { expectNoViolations, watchViolations } from './csp-watch';

test('próximos meses: sin conexión, cambia de mes, suma «Todas» y vuelve a la lista donde estaba', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-04-12T12:00:00-05:00'));
  await page.setViewportSize({ width: 320, height: 640 });
  const consoleErrors = await watchViolations(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Ver con datos de ejemplo' }).click();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.goto('programados/?tipo=tarjetas');

  // Una segunda tarjeta, para que haya «Todas».
  await page.getByRole('button', { name: 'Agregar tarjeta' }).click();
  await page.getByLabel('Nombre').fill('Roja');
  await page.getByLabel('Día en que pagas').fill('5');
  await page.getByLabel('Día de corte').fill('20');
  await page.getByRole('radio', { name: 'Efectivo' }).click();
  await page.getByRole('button', { name: 'Guardar tarjeta' }).click();
  await page.getByRole('button', { name: 'Agregar compra en Roja' }).click();
  await page.getByLabel('Qué compraste').fill('Mesa');
  await page.getByLabel('Monto').fill('300000');
  await page.getByRole('radio', { name: '3', exact: true }).click();
  await expect(page.getByLabel('Primera cuota')).toHaveValue('2026-05-05');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Sí, guardar la compra' }).click();

  // 1) Se abre en la tarjeta que se tocó y en el próximo pago: solo el manejo de abril, que vence el 15.
  const button = page.getByRole('button', { name: 'Próximos meses de Visa de ejemplo' });
  await button.scrollIntoViewIfNeeded();
  const scrollY = await page.evaluate(() => window.scrollY);
  expect(scrollY).toBeGreaterThan(0);
  await button.click();
  const view = page.getByRole('region', { name: 'Próximos meses' });
  await expect(view.getByRole('heading', { name: 'Abril · pagas hasta el 15 abr' })).toBeVisible();
  await expect(view).toContainText('Más o menos $18.000');

  // 2) Otro mes: la barra se puede tocar y la página no se desborda a 320 px.
  const may = view.getByRole('button', { name: 'Mayo, más o menos $140.440' });
  const box = (await may.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await may.click();
  await expect(may).toHaveAttribute('aria-pressed', 'true');
  await expect(view.getByRole('list', { name: 'Qué incluye' }).getByRole('listitem')).toHaveText(['Televisorcuota 1 de 12$100.000', 'Intereses (estimado)$22.440', 'Cuota de manejomayo$18.000']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  // 3) «Todas»: el mismo mes, con las dos tarjetas.
  await view.getByRole('radio', { name: 'Todas' }).click();
  await expect(view).toContainText('Más o menos $240.440');
  await expect(view.getByRole('group', { name: 'Roja' })).toContainText('Pagas hasta el 5 may');
  await expect(view.getByRole('group', { name: 'Roja' })).toContainText('$100.000');
  await expect(view.getByRole('group', { name: 'Visa de ejemplo' })).toContainText('$140.440');

  // 4) El «atrás» del celular y «Volver» regresan a la lista, en el mismo punto.
  await page.goBack();
  await expect(button).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollY);
  await button.click();
  await view.getByRole('button', { name: 'Volver a Tarjetas' }).click();
  await expect(button).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollY);
  await expect(page).toHaveURL(/\/programados\/?\?tipo=tarjetas$/);
  await expectNoViolations(page, consoleErrors);
});
