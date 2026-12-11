import { test, expect } from '@playwright/test';

test('production build opens, renders and saves with only same-origin requests', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const cspErrors: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:')) foreign.push(u);
  });
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text());
  });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByRole('searchbox', { name: 'Search document' }).fill('alpha');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 3');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  expect(dl.suggestedFilename()).toBe('three-pages.pdf');
  expect(foreign).toEqual([]);
  expect(cspErrors).toEqual([]);
});

test('csp meta present', async ({ page }) => {
  await page.goto('/');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("'wasm-unsafe-eval'");
  expect(csp).toContain("form-action 'none'");
});

test('works offline after first load', async ({ page, context }) => {
  await page.goto('/');
  // wait until the service worker has precached everything and controls the page
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 20_000 });
  await context.setOffline(false);
});

test('installable manifest', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel=manifest]').getAttribute('href');
  const m = await (await request.get(new URL(href!, page.url()).href)).json();
  expect(m).toMatchObject({ name: 'PDF Editor', display: 'standalone', start_url: './' });
  const sizes = m.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const i of m.icons) expect((await request.get(new URL(i.src, page.url()).href)).status()).toBe(200);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("manifest-src 'self'");
  expect(csp).toContain("worker-src 'self'");
});

test('engine assets load from content-versioned URLs', async ({ page }) => {
  const engineUrls: string[] = [];
  page.on('request', (r) => {
    if (/\/engine\//.test(r.url())) engineUrls.push(new URL(r.url()).pathname);
  });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  expect(engineUrls.length).toBeGreaterThan(0);
  for (const u of engineUrls) expect(u).toMatch(/\/engine\/[0-9a-f]{10,}\/[^/]+$/);
});

test('fonts cached after first use', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  const ok = await page.evaluate(async () => (await fetch('./fonts/Lato-regular.ttf')).ok);
  expect(ok).toBe(true);
  await context.setOffline(true);
  const offline = await page.evaluate(async () => {
    const r = await fetch('./fonts/Lato-regular.ttf');
    return [r.ok, (await r.arrayBuffer()).byteLength > 1000];
  });
  expect(offline).toEqual([true, true]);
  await context.setOffline(false);
});

test('text box works offline before its font was ever downloaded', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  // this first visit fetched the engine itself (not via the worker): let it finish
  await expect(page.locator('.engine-status')).toBeHidden({ timeout: 20_000 });
  await context.setOffline(true);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Text box', exact: true }).click();
  const box = (await page.getByTestId('page-0').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.5);
  await page.getByRole('textbox', { name: 'Text box' }).fill('Offline');
  await page.getByRole('textbox', { name: 'Text box' }).press('ControlOrMeta+Enter');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /add text box/i);
  await expect(page.getByTestId('toast')).toContainText('built-in');
  await context.setOffline(false);
});

test('OCR assets: not fetched on load, cached after first use', async ({ page, context }) => {
  const ocrRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/ocr/')) ocrRequests.push(r.url());
  });
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  expect(ocrRequests).toEqual([]);
  expect(await page.evaluate(async () => (await fetch('./ocr/eng.traineddata.gz')).ok)).toBe(true);
  await context.setOffline(true);
  expect(await page.evaluate(async () => (await (await fetch('./ocr/eng.traineddata.gz')).arrayBuffer()).byteLength > 1_000_000)).toBe(true);
  await context.setOffline(false);
});

test('OCR runs under the production CSP', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('/');
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1400, 400);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    g.font = '72px Arial, Helvetica, sans-serif';
    g.fillText('Invoice 2048', 100, 220);
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
  await page.setInputFiles('input[type=file]', { name: 'scan.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.getByRole('dialog', { name: 'Create PDF from images' }).getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name: 'Recognize text (OCR)…' }).click();
  await page.getByRole('dialog', { name: 'Recognize text (OCR)' }).getByRole('button', { name: 'Recognize' }).click();
  await expect(page.getByTestId('toast')).toHaveText('Recognized text on 1 page.', { timeout: 90_000 });
  expect(errors.filter((e) => /Content Security Policy|Refused/.test(e))).toEqual([]);
});
