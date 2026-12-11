import { test, expect, type Page } from '@playwright/test';
import { clickAt, openFixture } from './helpers';

/** Opens a one-page "scan": an image of printed text, made into a PDF by the app. */
async function openScan(page: Page, small = false) {
  await page.goto('/');
  const png = await page.evaluate(async (small) => {
    const k = small ? 0.36 : 1;
    const c = new OffscreenCanvas(Math.round(1700 * k), Math.round(600 * k));
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    g.font = `${Math.round(72 * k)}px Arial, Helvetica, sans-serif`;
    g.fillText('Invoice 2048', 120 * k, 220 * k);
    g.fillText('Total due today', 120 * k, 400 * k);
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  }, small);
  await page.setInputFiles('input[type=file]', { name: 'scan.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.getByRole('dialog', { name: 'Create PDF from images' }).getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}
async function ocr(page: Page) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name: 'Recognize text (OCR)…' }).click();
  await page.getByRole('dialog', { name: 'Recognize text (OCR)' }).getByRole('button', { name: 'Recognize' }).click();
}
async function find(page: Page, q: string) {
  await page.locator('.canvas-area').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByRole('searchbox', { name: 'Search document' }).fill(q);
  return page.getByTestId('search-count');
}

test('ocr makes a scan searchable', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page);
  await expect(await find(page, 'Invoice')).toHaveText('No results');
  await page.keyboard.press('Escape');
  await ocr(page);
  await expect(page.getByTestId('toast')).toHaveText('Recognized text on 1 page.', { timeout: 90_000 });
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /recognize/i);
  await expect(await find(page, 'Invoice')).toHaveText('1 of 1');
  await expect(await find(page, 'total due')).toHaveText('1 of 1');
  // the highlight sits on the word in the image (left part, upper line)
  const hl = (await page.locator('.search-hit').first().boundingBox())!;
  const pg = (await page.getByTestId('page-0').boundingBox())!;
  expect((hl.x - pg.x) / pg.width).toBeLessThan(0.2);
  expect((hl.y - pg.y) / pg.height).toBeGreaterThan(0.2);
  expect((hl.y - pg.y) / pg.height).toBeLessThan(0.45);
});

test('cancel OCR leaves the document unchanged', async ({ page }) => {
  test.setTimeout(60_000);
  await openScan(page);
  await ocr(page);
  await page.getByRole('dialog', { name: 'Recognizing text' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog', { name: 'Recognizing text' })).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).not.toHaveAttribute('title', /recognize/i);
  await expect(await find(page, 'Invoice')).toHaveText('No results');
});

test('ocr skips pages that already have text by default', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await ocr(page);
  await expect(page.getByTestId('toast')).toHaveText('Every page already has text. Choose “All pages” to recognize them anyway.');
});

test('ocr does not turn comments into page text', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page, true); // 612 × 216 pt: a 12 pt note is plainly legible
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Text box', exact: true }).click();
  await clickAt(page, 0, [330, 170], [612, 216]);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await box.fill('Secretword');
  await box.press('ControlOrMeta+Enter');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /text box/i);
  await ocr(page);
  await expect(page.getByTestId('toast')).toHaveText('Recognized text on 1 page.', { timeout: 90_000 });
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByRole('button', { name: 'Document tools' }).click();
      await page.getByRole('menuitem', { name: 'Export as text' }).click();
    })(),
  ]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  expect(text).toContain('Invoice');
  expect(text.toLowerCase()).not.toContain('secretword');
});

test('opening another file during OCR stops it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route(/eng\.traineddata\.gz$/, async (r) => {
    await new Promise((res) => setTimeout(res, 2500));
    await r.continue();
  });
  await openScan(page);
  await ocr(page);
  await expect(page.getByRole('dialog', { name: 'Recognizing text' })).toBeVisible();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  if (await discard.isVisible().catch(() => false)) await discard.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('doc-title')).toHaveText('three-pages.pdf');
  await expect(page.getByRole('dialog', { name: 'Recognizing text' })).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(4000);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).not.toHaveAttribute('title', /recognize/i);
  await expect(page.getByText('Recognized text on')).toHaveCount(0);
});
