import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';
import { CUT_CHANGE_WITH_PAYMENTS } from '../src/application/cut-change-switch';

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
async function watchViolations(page: Page, isAllowed: (msg: ConsoleMessage) => boolean = () => false): Promise<string[]> {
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

async function expectNoViolations(page: Page, consoleErrors: string[]): Promise<void> {
  // Los avisos llegan al pedir cada recurso: se espera a que terminen las descargas y las fuentes.
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
  expect(consoleErrors).toEqual([]);
}

const mainScreen = (page: Page) => page.getByRole('heading', { name: /mis finanzas/i });

test('la CSP está en el <head>, antes de scripts y estilos, y no bloquea nada bajo /finanzas/', async ({ page }) => {
  const consoleErrors = await watchViolations(page);
  await page.goto('./');

  const meta = page.locator('head meta[http-equiv="Content-Security-Policy"]');
  await expect(meta).toHaveCount(1);
  // La política solo protege lo que viene después de ella en el documento.
  const precedesResources = await page.evaluate(() => {
    const head = document.head;
    const csp = head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    if (!csp) return false;
    const resources = head.querySelectorAll('script, style, link');
    return [...resources].every((el) => csp.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(precedesResources).toBe(true);
  // Los scripts en línea se autorizan por huella, nunca en bloque ni con eval.
  const scriptSrc = /script-src ([^;]*)/.exec((await meta.getAttribute('content')) ?? '')?.[1] ?? '';
  expect(scriptSrc).toMatch(/^'self'( 'sha256-[A-Za-z0-9+/=]+')+$/);

  await expect(page).toHaveTitle('Mis Finanzas');
  await expect(mainScreen(page)).toBeVisible();
  // La fuente Inter se sirve desde el propio sitio y debe cargar.
  expect(await page.evaluate(async () => (await document.fonts.ready, [...document.fonts].some((f) => f.status === 'loaded')))).toBe(true);
  await expectNoViolations(page, consoleErrors);
});

test('sin conexión, la app recargada vuelve a abrir la pantalla principal', async ({ page, context }) => {
  const consoleErrors = await watchViolations(page);
  await page.goto('./');
  await expect(mainScreen(page)).toBeVisible();

  // El service worker termina de instalarse (y de guardar el sitio) y toma el control de la página.
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toMatch(/\/finanzas\/$/);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await context.setOffline(true);
  await page.reload();
  await expect(mainScreen(page)).toBeVisible();
  await expect(page).toHaveTitle('Mis Finanzas');
  await expectNoViolations(page, consoleErrors);
});

// Cada pantalla es su propia página HTML con sus propias huellas: se abren una por una, en frío.
const ROUTES = [
  'agregar/',
  'ajustes/',
  'historial/',
  // Las dos vistas nuevas del Historial: el gasto por categoría y el historial filtrado desde una fila.
  'historial/?vista=gasto',
  'historial/?vista=gasto&mes=2026-10',
  'historial/?mes=2026-10&categoria=mercado',
  'programados/',
  // El selector Gastos | Ingresos: la vista de ingresos programados.
  'programados/?tipo=ingresos',
  // La vista de tarjetas de crédito.
  'programados/?tipo=tarjetas',
  'cuentas/nueva/',
  'cuentas/editar/',
  'movimientos/editar/',
];

for (const route of ROUTES) {
  test(`/finanzas/${route} abre sin violaciones de CSP`, async ({ page }) => {
    const consoleErrors = await watchViolations(page);
    await page.goto(route);
    await expect(page.locator('head meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expectNoViolations(page, consoleErrors);
  });
}

test('sin conexión, "En qué gasto" vuelve a abrir y muestra el estado vacío', async ({ page, context }) => {
  const consoleErrors = await watchViolations(page);
  await page.goto('historial/?vista=gasto');
  await expect(page.getByRole('heading', { level: 2, name: /\d{4}$/ })).toBeVisible();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('group', { name: 'Vista' })).toBeVisible();
  await expect(page.getByText(/Todavía no hay gastos en/)).toBeVisible();
  await expectNoViolations(page, consoleErrors);
});

test('sin conexión, Programados vuelve a abrir con el selector y la vista de ingresos', async ({ page, context }) => {
  const consoleErrors = await watchViolations(page);
  await page.goto('programados/');
  await expect(page.getByRole('group', { name: 'Tipo de programado' })).toBeVisible();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  await context.setOffline(true);
  await page.reload();
  await page.getByRole('link', { name: 'Ingresos' }).click();
  await expect(page.getByRole('link', { name: 'Ingresos' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByText('No tienes ingresos programados. Agrega tu sueldo o lo que recibes seguido.')).toBeVisible();
  await page.getByRole('link', { name: 'Gastos' }).click();
  await expect(page.getByText(/No tienes gastos programados/)).toBeVisible();
  await expectNoViolations(page, consoleErrors);
});

test('tarjetas: crea tarjeta y compra, paga parcial, paga con plata de más y deshace, sin conexión y sin violaciones de CSP', async ({ page, context }) => {
  // Día fijo en Colombia: así la cuota 1 de la compra (15 de abril) ya está vencida y los montos son exactos.
  await page.clock.setFixedTime(new Date('2026-04-20T12:00:00-05:00'));
  const consoleErrors = await watchViolations(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Ver con datos de ejemplo' }).click();
  await expect(page.getByText('Deuda total en tarjetas')).toBeVisible();

  // Inicio junta lo de la tarjeta en un solo pago por fecha, que lleva a Tarjetas. El manejo de abril venció el 15:
  // queda en hoy y lo dice.
  await page.goto('./?h=3m');
  const cardPayment = page.getByRole('link', { name: /^Pago de Visa de ejemplo/ }).first();
  await expect(cardPayment).toContainText('20 abr 2026 · Bancolombia · Manejo · incluye lo vencido$ 18.000');
  expect((await cardPayment.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await cardPayment.click();
  await expect(page.getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('aria-current', 'true');

  await page.goto('programados/?tipo=tarjetas');
  await expect(page.getByRole('link', { name: 'Tarjetas' })).toHaveAttribute('aria-current', 'true');
  expect((await page.getByRole('link', { name: 'Tarjetas' }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();

  // 1) Tarjeta y compra.
  await page.getByRole('button', { name: 'Agregar tarjeta' }).click();
  await page.getByLabel('Nombre').fill('Mi Visa');
  await page.getByLabel('Día en que pagas').fill('15');
  await page.getByLabel('Día de corte').fill('30');
  await page.getByRole('radio', { name: 'Bancolombia' }).click();
  await page.getByRole('radio', { name: 'Con intereses' }).click();
  await page.getByLabel('Tasa', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Guardar tarjeta' }).click();

  const card = page.locator('li', { has: page.getByRole('heading', { name: 'Mi Visa' }) });
  await card.getByRole('button', { name: 'Agregar compra en Mi Visa' }).click();
  await page.getByLabel('Qué compraste').fill('Nevera');
  await page.getByLabel('Monto').fill('1200000');
  await page.getByRole('radio', { name: '12', exact: true }).click();
  await page.getByLabel('Fecha de la compra').fill('2026-03-02');
  await expect(page.getByLabel('Primera cuota')).toHaveValue('2026-04-15');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByText('Vas a pagar 12 cuotas de $100.000: la primera el 15 abr y la última el 15 mar 2027. Intereses estimados: $156.000, se cobran aparte cada mes. Total a pagar: $1.356.000.')).toBeVisible();
  await page.getByRole('button', { name: 'Sí, guardar la compra' }).click();
  await expect(card.getByText('Debes en total $1.200.000')).toBeVisible();
  await expect(card.getByText('Vencido $124.000')).toBeVisible();

  // 2) Pago parcial: lo que falta sigue vencido.
  await card.getByRole('button', { name: 'Pagar tarjeta Mi Visa' }).click();
  await expect(page.getByRole('button', { name: 'Pago mínimo $124.000' })).toBeVisible();
  await page.getByLabel('¿Cuánto pagaste?').fill('100000');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Así se reparte tu pago de $100.000' })).toBeVisible();
  await expect(page.getByText('Queda vencido $24.000. Sigue vencido y el interés del próximo mes sube un poco.')).toBeVisible();
  await page.getByRole('button', { name: 'Sí, registrar el pago' }).click();
  await expect(page.getByText('Pago registrado.')).toBeVisible();
  await expect(card.getByText('Vencido $24.000')).toBeVisible();

  // 3) Pago con plata de más: adelanta las próximas cuotas, sin preguntar nada.
  await card.getByRole('button', { name: 'Pagar tarjeta Mi Visa' }).click();
  await page.getByLabel('¿Cuánto pagaste?').fill('500000');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Así se reparte tu pago de $500.000' })).toBeVisible();
  await expect(page.getByRole('radiogroup')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sí, registrar el pago' }).click();
  await expect(page.getByText('Pago registrado.')).toBeVisible();
  await expect(card.getByText(/^Vencido/)).toHaveCount(0);

  // 4) Deshacer el último pago: vuelve lo vencido de antes.
  await card.getByRole('button', { name: 'Deshacer último pago de la tarjeta Mi Visa' }).click();
  await expect(card.getByText('Se borra el pago de $500.000 del 20 abr y su dinero vuelve a la cuenta. Las cuotas que cubrió vuelven a quedar pendientes.')).toBeVisible();
  await card.getByRole('button', { name: 'Sí, deshacer' }).click();
  await expect(card.getByText('Vencido $24.000')).toBeVisible();

  // Lo pagado sigue ahí al volver a abrir, todavía sin conexión.
  await page.reload();
  const reopened = page.locator('li', { has: page.getByRole('heading', { name: 'Mi Visa' }) });
  await expect(reopened.getByText('Vencido $24.000')).toBeVisible();
  await expect(reopened.getByRole('button', { name: 'Deshacer último pago de la tarjeta Mi Visa' })).toBeVisible();
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

const NU = 'Credito nu';
const advanceCard = (page: Page) => page.locator('li', { has: page.getByRole('heading', { name: NU }) });

/** Las líneas del extracto, todas y en orden: así una línea de más o una cifra distinta también falla. */
async function expectStatement(page: Page, dates: { due: string; period: string; closes?: string }, lines: [label: string, amount: string][]): Promise<void> {
  const statement = page.getByRole('region', { name: `Extracto de ${NU}` });
  await expect(statement.getByText(`Fecha límite ${dates.due}`, { exact: true })).toBeVisible();
  await expect(statement.getByText(`Periodo ${dates.period}`, { exact: true })).toBeVisible();
  // Solo mientras el periodo sigue abierto se avisa cuándo cierra.
  const note = statement.getByText(/^Este extracto cierra/);
  if (dates.closes) {
    await expect(note).toHaveText(`Este extracto cierra el ${dates.closes}. Después de ese día se suman al pago mínimo las cuotas de tus compras que debas pagar el ${dates.due}.`);
  } else await expect(note).toHaveCount(0);
  await expect(statement.getByRole('term')).toHaveText(lines.map(([label]) => label));
  await expect(statement.getByRole('definition')).toHaveText(lines.map(([, amount]) => amount));
}

/** Inicio: la única cuenta, con su saldo y lo disponible después de los pagos que vienen este mes. */
async function expectBalance(page: Page, balance: string, available: string): Promise<void> {
  await page.goto('./');
  await expect(page.getByRole('list', { name: 'Tus cuentas' }).getByRole('listitem')).toHaveText([`Bancolombia${balance}Disponible ${available}Editar`]);
}

/** 3 de noviembre: crea la cuenta y la tarjeta (pago 18, corte 28, sin intereses) y registra el avance. Termina en la lista de tarjetas. */
async function registerAdvance(page: Page): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-11-03T12:00:00-05:00'));
  await page.goto('cuentas/nueva/');
  await page.getByLabel('Nombre de la cuenta').fill('Bancolombia');
  await page.getByRole('radio', { name: 'Banco', exact: true }).click();
  await page.getByLabel('Saldo actual').fill('5000000');
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Inicio' })).toBeVisible();

  await page.goto('programados/?tipo=tarjetas');
  await page.getByRole('button', { name: 'Agregar tarjeta' }).click();
  await page.getByLabel('Nombre').fill(NU);
  await page.getByLabel('Día en que pagas').fill('18');
  await page.getByLabel('Día de corte').fill('28');
  await page.getByRole('radio', { name: 'Bancolombia' }).click();
  await expect(page.getByRole('radio', { name: 'Sin intereses' })).toBeChecked();
  await page.getByRole('button', { name: 'Guardar tarjeta' }).click();

  await page.getByRole('button', { name: `Agregar compra en ${NU}` }).click();
  await page.getByLabel('Qué compraste').fill('Avance a cuenta');
  await page.getByLabel('Monto').fill('1000000');
  await page.getByRole('radio', { name: 'Otro' }).click();
  await page.getByLabel('¿Cuántas cuotas?').fill('8');
  await page.getByLabel('Fecha de la compra').fill('2026-11-03');
  // La compra entra en el corte del 28 de noviembre, que se paga el 18 de diciembre.
  await expect(page.getByLabel('Primera cuota')).toHaveValue('2026-12-18');
  await page.getByRole('switch', { name: 'Es un avance' }).click();
  await expect(page.getByLabel('Comisión del avance')).toHaveValue('5.000');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(
    page.getByText('Vas a pagar 8 cuotas de $125.000: la primera el 18 dic y la última el 18 jul 2027. Comisión: $5.000 con la primera cuota. Total a pagar: $1.005.000.', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sí, guardar la compra' }).click();
  await expect(advanceCard(page).getByText('cuota 1 de 8 · $125.000 el 18 dic', { exact: true })).toBeVisible();
}

/**
 * Paga con «Otro valor» desde la lista de tarjetas: 130.000 son lo del mes y el resto va al pago siguiente y, si sobra,
 * baja las cuotas que siguen. `extra` es lo que la línea del avance dice de eso.
 */
async function payOther(page: Page, typed: string, shown: string, extra: string): Promise<void> {
  await page.getByRole('button', { name: `Pagar tarjeta ${NU}` }).click();
  await expect(page.getByRole('button', { name: 'Pago mínimo $130.000' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pago total $1.005.000' })).toBeVisible();
  await page.getByRole('button', { name: 'Otro valor' }).click();
  await page.getByLabel('¿Cuánto pagaste?').fill(typed);
  await page.getByRole('button', { name: 'Continuar' }).click();

  const breakdown = page.getByRole('region', { name: `Así se reparte tu pago de ${shown}` });
  await expect(breakdown.getByText('Desde Bancolombia, el 1 dic', { exact: true })).toBeVisible();
  await expect(breakdown.getByRole('listitem')).toHaveText([`Avance a cuenta: $125.000 de capital y $5.000 de comisión. ${extra}`]);
  // La plata de más ya no pregunta nada.
  await expect(page.getByRole('radiogroup')).toHaveCount(0);
  await breakdown.getByRole('button', { name: 'Sí, registrar el pago' }).click();
  await expect(page.getByText('Pago registrado.')).toBeVisible();
}

test('avance como en Nu: 8 cuotas de $125.000, comisión, plata de más y deshacer, sin violaciones de CSP', async ({ page }) => {
  const consoleErrors = await watchViolations(page);
  await registerAdvance(page);

  // 1) Recién registrado: aún no hay nada que pagar en este corte, pero la comisión ya está en el total.
  await expectStatement(page, { due: '18 nov', period: '29 sep – 28 oct' }, [
    ['Pago mínimo', '$0'],
    ['Pago total', '$1.005.000'],
  ]);
  await expectNoViolations(page, consoleErrors);

  // 2) Pasado el corte: la primera cuota y la comisión, en líneas separadas.
  const december = { due: '18 dic', period: '29 oct – 28 nov' };
  const billed: [string, string][] = [
    ['Cuotas del mes', '$125.000'],
    ['Comisiones', '$5.000'],
    ['Pago mínimo', '$130.000'],
    ['Pago total', '$1.005.000'],
  ];
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-05:00'));
  await page.reload();
  const card = advanceCard(page);
  await expectStatement(page, december, billed);
  await expect(card.getByText('Debes en total $1.000.000', { exact: true })).toBeVisible();
  await expect(card.getByText('cuota 1 de 8 · $125.000 el 18 dic', { exact: true })).toBeVisible();
  await expect(card.getByText('Comisión $5.000 el 18 dic', { exact: true })).toBeVisible();
  await expectNoViolations(page, consoleErrors);
  await expectBalance(page, '$ 5.000.000', '$ 4.870.000');

  // 3) Pagar de más, como el banco: 125.000 al pago de enero y 125.000 bajan las 6 cuotas que siguen; la próxima es la 3.
  await page.goto('programados/?tipo=tarjetas');
  await payOther(page, '380000', '$380.000', '$125.000 al pago del 18 ene. $125.000 bajan tus cuotas siguientes: quedan 6 de $104.167.');
  await expect(card.getByText('cuota 3 de 8 · $104.167 el 18 feb 2027', { exact: true })).toBeVisible();
  await expect(card.getByText('Debes en total $625.000', { exact: true })).toBeVisible();
  await expect(card.getByText(/^Comisión/)).toHaveCount(0);
  await expectStatement(page, december, [
    ['Pago mínimo', '$0'],
    ['Pago total', '$625.000'],
  ]);
  await expectNoViolations(page, consoleErrors);

  // El historial separa el capital de la comisión, y juntos son lo que salió de la cuenta.
  await page.goto('historial/');
  const movements = page.getByRole('region', { name: 'Hoy' }).getByRole('listitem');
  await expect(movements).toHaveCount(2);
  const capital = movements.filter({ hasText: 'Avance a cuenta (pago de tarjeta)' });
  await expect(capital.getByText('-$ 375.000', { exact: true })).toBeVisible();
  const commission = movements.filter({ hasText: 'Avance a cuenta (comisión)' });
  await expect(commission.getByText('-$ 5.000', { exact: true })).toBeVisible();
  await expectNoViolations(page, consoleErrors);
  await expectBalance(page, '$ 4.620.000', '$ 4.620.000');

  // 4) Deshacer: todo vuelve a como estaba antes del pago.
  await page.goto('programados/?tipo=tarjetas');
  await card.getByRole('button', { name: `Deshacer último pago de la tarjeta ${NU}` }).click();
  await expect(card.getByText('Se borra el pago de $380.000 del 1 dic y su dinero vuelve a la cuenta. Las cuotas que cubrió vuelven a quedar pendientes.', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Sí, deshacer' }).click();
  await expectStatement(page, december, billed);
  await expect(card.getByText('cuota 1 de 8 · $125.000 el 18 dic', { exact: true })).toBeVisible();
  await expect(card.getByText('Comisión $5.000 el 18 dic', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Deshacer último pago de la tarjeta ${NU}` })).toHaveCount(0);
  await expectNoViolations(page, consoleErrors);

  await page.goto('historial/');
  await expect(page.getByText(/^Todavía no hay movimientos\./)).toBeVisible();
  await expectBalance(page, '$ 5.000.000', '$ 4.870.000');
  await expectNoViolations(page, consoleErrors);
});

test('copia de seguridad: el avance pagado en parte se recupera en un navegador limpio con el mismo extracto', async ({ page, browser, baseURL }, testInfo) => {
  const consoleErrors = await watchViolations(page);
  await registerAdvance(page);
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-05:00'));
  await page.reload();
  await payOther(page, '200000', '$200.000', '$70.000 al pago del 18 ene.');

  // Entre el pago y el corte, el mínimo de enero aún está en 0: el extracto dice cuándo cierra.
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00-05:00'));
  await page.goto('programados/?tipo=tarjetas');
  await expectStatement(page, { due: '18 ene 2027', period: '29 nov – 28 dic', closes: '28 dic' }, [
    ['Pago mínimo', '$0'],
    ['Pago total', '$805.000'],
  ]);

  // Pasado el corte de diciembre, el adelanto de 70.000 baja el pago de enero: 125.000 − 70.000.
  const AFTER_CUT = new Date('2026-12-29T12:00:00-05:00');
  const expectSameCard = async (p: Page) => {
    await p.goto('programados/?tipo=tarjetas');
    await expectStatement(p, { due: '18 ene 2027', period: '29 nov – 28 dic' }, [
      ['Cuotas del mes', '$125.000'],
      ['Adelanto aplicado', '\u2212$70.000'],
      ['Pago mínimo', '$55.000'],
      ['Pago total', '$805.000'],
    ]);
    await expect(advanceCard(p).getByText('cuota 2 de 8 · $55.000 el 18 ene 2027', { exact: true })).toBeVisible();
  };
  await page.clock.setFixedTime(AFTER_CUT);
  await expectSameCard(page);

  await page.goto('ajustes/');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Hacer copia de seguridad' }).click();
  const download = await downloading;
  const file = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(file);
  await expect(page.getByText(/^Tu copia está lista/)).toBeVisible();
  await expectNoViolations(page, consoleErrors);

  // Otro celular: un navegador sin ningún dato de la app.
  const otherContext = await browser.newContext({ baseURL });
  const other = await otherContext.newPage();
  const otherErrors = await watchViolations(other);
  await other.clock.setFixedTime(AFTER_CUT);
  await other.goto('./');
  await expect(other.getByRole('heading', { name: '¡Bienvenido a Mis Finanzas!' })).toBeVisible();
  await other.goto('ajustes/');
  await other.getByLabel('Recuperar copia').setInputFiles(file);
  const question = other.getByRole('alertdialog', { name: '¿Recuperar esta copia?' });
  await expect(question.getByText(/^Trae 1 cuenta, 2 movimientos, 0 gastos programados, 1 tarjeta y 1 compra con tarjeta \(hecha el 29 dic 2026\)\./)).toBeVisible();
  await question.getByRole('button', { name: 'Sí, recuperar' }).click();
  await expect(other.getByText('Listo, recuperamos tu copia.')).toBeVisible();
  await expectSameCard(other);
  await expectNoViolations(other, otherErrors);
  await otherContext.close();
});

test('cuadrar con el extracto: el pago mínimo pasa a ser el del banco y al quitar el ajuste vuelve el anterior', async ({ page }) => {
  const consoleErrors = await watchViolations(page);
  await registerAdvance(page);
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-05:00'));
  await page.reload();
  const card = advanceCard(page);
  const december = { due: '18 dic', period: '29 oct – 28 nov' };
  const before: [string, string][] = [
    ['Cuotas del mes', '$125.000'],
    ['Comisiones', '$5.000'],
    ['Pago mínimo', '$130.000'],
    ['Pago total', '$1.005.000'],
  ];
  await expectStatement(page, december, before);

  // El extracto del banco cobra 100.000 de capital y 7.300 de intereses, y deja 880.000 en 7 cuotas.
  await card.getByRole('button', { name: 'Cuadrar con el extracto: Avance a cuenta' }).click();
  const form = page.getByRole('form', { name: 'Cuadrar Avance a cuenta con el extracto' });
  await expect(form.getByText('Fecha límite del extracto: 18 dic', { exact: true })).toBeVisible();
  await expect(form.getByLabel('Fecha de la siguiente cuota')).toHaveValue('2027-01-18');
  await form.getByLabel('Capital que cobra este extracto').fill('100000');
  await form.getByLabel('Intereses que cobra este extracto').fill('7300');
  await form.getByLabel('Saldo que queda después').fill('880000');
  await form.getByLabel('Cuotas que faltan').fill('7');
  await form.getByRole('button', { name: 'Ver antes y después' }).click();

  const confirm = page.getByRole('region', { name: 'Confirmar cuadre de Avance a cuenta' });
  await expect(confirm.getByRole('row', { name: /pago mínimo/i }).getByRole('cell')).toHaveText(['$130.000', '$112.300']);
  await expect(confirm.getByRole('row', { name: /deuda/i }).getByRole('cell')).toHaveText(['$1.000.000', '$980.000']);
  await confirm.getByRole('button', { name: 'Sí, cuadrar la compra' }).click();

  await expectStatement(page, december, [
    ['Cuotas del mes', '$100.000'],
    ['Intereses', '$7.300'],
    ['Comisiones', '$5.000'],
    ['Pago mínimo', '$112.300'],
    ['Pago total', '$992.300'],
  ]);
  await expect(card.getByText('Cuadrada con el extracto el 1 dic', { exact: true })).toBeVisible();
  await expect(card.getByText('Debes en total $980.000', { exact: true })).toBeVisible();
  await expectNoViolations(page, consoleErrors);
  // No mueve plata.
  await expectBalance(page, '$ 5.000.000', '$ 4.887.700');

  // Quitar el ajuste deja todo como estaba.
  await page.goto('programados/?tipo=tarjetas');
  await card.getByRole('button', { name: 'Quitar ajuste: Avance a cuenta' }).click();
  await card.getByRole('button', { name: 'Sí, quitar ajuste' }).click();
  await expectStatement(page, december, before);
  await expect(card.getByText(/^Cuadrada con el extracto/)).toHaveCount(0);
  await expect(card.getByText('cuota 1 de 8 · $125.000 el 18 dic', { exact: true })).toBeVisible();
  await expectNoViolations(page, consoleErrors);
  await expectBalance(page, '$ 5.000.000', '$ 4.870.000');
});

test('una dirección que no existe muestra la página 404, sin violaciones de CSP', async ({ page, baseURL }) => {
  const missingUrl = new URL('esta-pagina-no-existe/', baseURL).href;
  // Permitido solo esto: Chromium siempre avisa en consola cuando el propio documento responde 404.
  const consoleErrors = await watchViolations(page, (msg) => msg.location().url === missingUrl && /status of 404/.test(msg.text()));
  const response = await page.goto(missingUrl);
  expect(response?.status()).toBe(404);
  await expect(page.locator('head meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: '404' })).toBeVisible();
  await expectNoViolations(page, consoleErrors);
});

test('cambiar el corte de una tarjeta con pagos: confirma el periodo nuevo y lo ya cortado no cambia', async ({ page }) => {
  const consoleErrors = await watchViolations(page);
  await registerAdvance(page);
  // 1 de diciembre: se paga el extracto del 18 de diciembre (corte del 28 de noviembre).
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-05:00'));
  await page.reload();
  const card = advanceCard(page);
  await card.getByRole('button', { name: `Pagar tarjeta ${NU}` }).click();
  await page.getByRole('button', { name: 'Otro valor' }).click();
  await page.getByLabel('¿Cuánto pagaste?').fill('130000');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Sí, registrar el pago' }).click();
  await expect(page.getByText('Pago registrado.')).toBeVisible();

  // 2 de diciembre: el corte era el 5, no el 28.
  await page.clock.setFixedTime(new Date('2026-12-02T12:00:00-05:00'));
  await page.reload();
  await advanceCard(page).getByRole('button', { name: `Editar tarjeta ${NU}` }).click();
  await page.getByLabel('Día de corte').fill('5');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  if (!CUT_CHANGE_WITH_PAYMENTS) {
    // Versión con el interruptor apagado: se niega como siempre y nada cambia.
    await expect(page.getByText('Esta tarjeta ya tiene pagos con el pago único. Para cambiar el día de corte, primero deshazlos con «Deshacer último pago de la tarjeta».')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Confirmar el nuevo día de corte' })).toHaveCount(0);
    await expectNoViolations(page, consoleErrors);
    return;
  }
  const confirm = page.getByRole('region', { name: 'Confirmar el nuevo día de corte' });
  await expect(confirm.getByText('Los extractos que ya cortaron no cambian. Desde hoy la tarjeta corta el día 5.', { exact: true })).toBeVisible();
  await expect(confirm.getByText(/^Próximo extracto:/)).toHaveText('Próximo extracto: 29 nov 2026 – 5 ene 2027 (antes 29 nov – 28 dic). Se paga el 18 ene 2027.');
  await expectNoViolations(page, consoleErrors);
  await confirm.getByRole('button', { name: 'Sí, cambiar el corte' }).click();
  // La confirmación se cierra solo cuando el cambio quedó guardado; luego vuelve la lista.
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agregar tarjeta' })).toBeVisible();

  // El extracto ya cortado y pagado sigue igual, y la deuda también.
  await expectStatement(page, { due: '18 dic', period: '29 oct – 28 nov' }, [
    ['Pago mínimo', '$0'],
    ['Pago total', '$875.000'],
  ]);
  await expect(advanceCard(page).getByText('Debes en total $875.000', { exact: true })).toBeVisible();
  // Después del 18 de diciembre se ve el periodo nuevo.
  await page.clock.setFixedTime(new Date('2026-12-19T12:00:00-05:00'));
  await page.reload();
  const statement = page.getByRole('region', { name: `Extracto de ${NU}` });
  await expect(statement.getByText(/^Periodo /)).toHaveText('Periodo 29 nov 2026 – 5 ene 2027');
  await expectNoViolations(page, consoleErrors);
});
