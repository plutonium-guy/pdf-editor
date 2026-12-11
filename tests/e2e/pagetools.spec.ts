import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import type * as PdfLib from 'pdf-lib';
import { openFixture } from './helpers';
const { PDFDocument } = createRequire(import.meta.url)('pdf-lib/cjs/index.js') as typeof PdfLib;

const cells = (page: Page) => page.getByRole('listbox', { name: 'Pages' }).getByRole('option');
async function pagesTab(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Pages' }).click();
  await expect(cells(page).first()).toBeVisible();
}
async function pageTool(page: Page, name: string) {
  await page.getByRole('toolbar').getByRole('button', { name: 'Page tools' }).click();
  await page.getByRole('menuitem', { name }).click();
}
async function download(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return { name: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
}
const sizes = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.page-slot')].length);

test('crop selected pages', async ({ page }) => {
  await pagesTab(page);
  await page.getByRole('option', { name: 'Page 2', exact: true }).click();
  await pageTool(page, 'Crop…');
  const dlg = page.getByRole('dialog', { name: 'Crop pages' });
  for (const side of ['Top', 'Right', 'Bottom', 'Left']) await dlg.getByLabel(side).fill('72');
  await dlg.getByRole('button', { name: 'Crop' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /crop/i);
  const pdf = await PDFDocument.load((await download(page, () => page.getByRole('button', { name: 'Save' }).click())).bytes);
  expect(Math.round(pdf.getPage(1).getCropBox().width)).toBe(468);
  expect(Math.round(pdf.getPage(0).getCropBox().width)).toBe(612);
});

test('n-up 4 per sheet downloads a new file', async ({ page }) => {
  await pagesTab(page);
  const { name, bytes } = await download(page, async () => {
    await pageTool(page, 'N-up…');
    const dlg = page.getByRole('dialog', { name: 'Pages per sheet' });
    await dlg.getByLabel('Pages per sheet').selectOption('4');
    await dlg.getByRole('button', { name: 'Create' }).click();
  });
  expect(name).toBe('three-pages (4-up).pdf');
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
});

test('alternate and mix interleaves another file', async ({ page }) => {
  await pagesTab(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pageTool(page, 'Alternate & mix…')]);
  await chooser.setFiles('tests/fixtures/links.pdf');
  await expect(cells(page)).toHaveCount(5);
  await page.getByRole('tab', { name: 'View' }).click();
  await page.locator('.canvas-area').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByRole('searchbox', { name: 'Search document' }).fill('Second page');
  await expect(page.locator('.results-list .r-page').first()).toHaveText('Page 4');
});

test('split pages in half and flip', async ({ page }) => {
  await pagesTab(page, 'mixed-sizes.pdf');
  await page.getByRole('option', { name: 'Page 2', exact: true }).click();
  await pageTool(page, 'Split in half');
  await expect(cells(page)).toHaveCount(4);
  await pageTool(page, 'Flip horizontally');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /flip/i);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cells(page)).toHaveCount(3);
  expect(await sizes(page)).toBe(3);
});

test('remove annotations', async ({ page }) => {
  await pagesTab(page, 'annotated.pdf');
  await pageTool(page, 'Remove annotations…');
  const dlg = page.getByRole('dialog', { name: 'Remove annotations' });
  await dlg.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('toast')).toHaveText('Removed 2 annotations.');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await expect(page.getByText('No comments yet')).toBeVisible();
});
