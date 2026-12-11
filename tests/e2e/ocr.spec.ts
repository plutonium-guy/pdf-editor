import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

/** Opens a one-page "scan": an image of printed text, made into a PDF by the app. */
async function openScan(page: Page) {
  await page.goto('/');
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1700, 600);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    g.font = '72px Arial, Helvetica, sans-serif';
    g.fillText('Invoice 2048', 120, 220);
    g.fillText('Total due today', 120, 400);
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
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
