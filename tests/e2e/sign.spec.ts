import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, openFixture, undoButton } from './helpers';

const bar = (page: Page) => page.getByRole('toolbar');
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Add signature' });

async function signTab(page: Page) {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Sign' }).click();
}

async function drawInDialog(page: Page) {
  const pad = dialog(page).getByLabel('Signature pad');
  const b = (await pad.boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + 120);
  await page.mouse.down();
  for (const [x, y] of [[120, 60], [200, 150], [300, 50], [420, 140], [540, 90]]) await page.mouse.move(b.x + x, b.y + y, { steps: 6 });
  await page.mouse.up();
}

test('draw signature and place it', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: 'Place' })).toBeDisabled();
  await drawInDialog(page);
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await expect(dialog(page)).toBeHidden();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [220, 360, 160, 80], 'dark')).toBeGreaterThan(30);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add signature/);
  await expect(page.locator('.annot-selection .handle')).toHaveCount(8);
});

test('typed signature', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await dialog(page).getByRole('tab', { name: 'Type' }).click();
  await dialog(page).getByLabel('Your name').fill('Jane Doe');
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [220, 370, 160, 60], 'dark')).toBeGreaterThan(30);
});

test('saved signature reused after reload', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await drawInDialog(page);
  await expect(dialog(page).getByLabel('Save signature')).toBeChecked();
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('tab', { name: 'Sign' }).click();
  await bar(page).getByRole('button', { name: 'Signature 1', exact: true }).click();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [220, 360, 160, 80], 'dark')).toBeGreaterThan(30);
});

test('delete saved signature', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await drawInDialog(page);
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await page.keyboard.press('Escape');
  await expect(bar(page).getByRole('button', { name: 'Signature 1', exact: true })).toBeVisible();
  await bar(page).getByRole('button', { name: 'Delete signature 1' }).click();
  await expect(bar(page).getByRole('button', { name: 'Signature 1', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pdf-editor.signatures') ?? '[]').length)).toBe(0);
});

test('unsaved signature is not stored', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await drawInDialog(page);
  await dialog(page).getByLabel('Save signature').uncheck();
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [220, 360, 160, 80], 'dark')).toBeGreaterThan(30);
  expect(await page.evaluate(() => localStorage.getItem('pdf-editor.signatures'))).toBeNull();
});

test('date stamp places today', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Date' }).click();
  await clickAt(page, 0, [100, 500]);
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  await expect.poll(() => countPixels(page, 0, [100, 492, 80, 16], 'dark')).toBeGreaterThan(20);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: 'Properties' }).getByRole('button', { name: new RegExp(today) })).toBeVisible();
});

test('signature survives save', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await drawInDialog(page);
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [220, 360, 160, 80], 'dark')).toBeGreaterThan(30);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const path = await download.path();
  await page.goto('/');
  await page.setInputFiles('input[type=file]', { name: 'signed.pdf', mimeType: 'application/pdf', buffer: (await import('node:fs')).readFileSync(path) });
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await expect.poll(() => countPixels(page, 0, [220, 360, 160, 80], 'dark')).toBeGreaterThan(30);
});

test('prepareSignatureImage downsizes a huge image quickly', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const path = '/src/ui/sign/signatures.ts';
    const { prepareSignatureImage } = await import(/* @vite-ignore */ path);
    const c = new OffscreenCanvas(6000, 4000);
    const g = c.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, 6000, 4000);
    const t = performance.now();
    const img = await prepareSignatureImage(c, 6000, 4000);
    return { w: img.width, h: img.height, len: img.rgba.length, ms: performance.now() - t };
  });
  expect(r).toMatchObject({ w: 1200, h: 800, len: 1200 * 800 * 4 });
  expect(r.ms).toBeLessThan(2000);
});

async function pngFile(page: Page, w: number, h: number, drawInk: boolean) {
  const b64 = await page.evaluate(async ({ w, h, drawInk }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    if (drawInk) {
      g.fillStyle = '#000';
      g.fillRect(w * 0.1, h * 0.4, w * 0.8, h * 0.2);
    }
    const blob = await c.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, { w, h, drawInk });
  return { name: 'sig.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

test('huge uploaded photo is placed downscaled', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await dialog(page).getByRole('tab', { name: 'Upload' }).click();
  await dialog(page).getByLabel('Signature image').setInputFiles(await pngFile(page, 6000, 4000, true));
  await expect(dialog(page).getByRole('button', { name: 'Place' })).toBeEnabled();
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await expect(dialog(page)).toBeHidden();
  await clickAt(page, 0, [300, 400]);
  await expect.poll(() => countPixels(page, 0, [240, 395, 120, 10], 'dark')).toBeGreaterThan(200);
});

test('blank upload explains instead of closing silently', async ({ page }) => {
  await signTab(page);
  await bar(page).getByRole('button', { name: 'Add signature' }).click();
  await dialog(page).getByRole('tab', { name: 'Upload' }).click();
  await dialog(page).getByLabel('Signature image').setInputFiles(await pngFile(page, 400, 200, false));
  await dialog(page).getByRole('button', { name: 'Place' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Nothing to place');
  await expect(dialog(page)).toBeVisible();
});
