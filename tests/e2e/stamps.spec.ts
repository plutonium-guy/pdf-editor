import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

async function tool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name }).click();
  return page.getByRole('dialog');
}
async function expectFound(page: Page, q: string, want: string, onPage?: string) {
  if (!(await page.getByRole('searchbox', { name: 'Search document' }).isVisible())) {
    await page.locator('.canvas-area').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('ControlOrMeta+f');
  }
  await page.getByRole('searchbox', { name: 'Search document' }).fill(q);
  await expect(page.getByTestId('search-count')).toHaveText(want);
  if (onPage) await expect(page.locator('.results-list .r-page').first()).toHaveText(onPage);
}

test('watermark', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const dlg = await tool(page, 'Watermark…');
  await dlg.getByLabel('Text', { exact: true }).fill('CONFIDENTIAL');
  await dlg.getByRole('button', { name: 'Add to pages' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /watermark/i);
  await expectFound(page, 'CONFIDENTIAL', '1 of 3');
});

test('page numbers', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const dlg = await tool(page, 'Page numbers…');
  await dlg.getByLabel('Format').selectOption('Page {page} of {pages}');
  await dlg.getByLabel('Position').selectOption('bottom-right');
  await dlg.getByRole('button', { name: 'Add to pages' }).click();
  await expectFound(page, 'Page 2 of 3', '1 of 1', 'Page 2');
});

test('bates numbering on a page range', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const dlg = await tool(page, 'Bates numbering…');
  await dlg.getByLabel('Prefix').fill('ABC');
  await dlg.getByLabel('Start at').fill('7');
  await dlg.getByLabel('Digits').fill('4');
  await dlg.getByLabel('Pages', { exact: true }).fill('2-3');
  await dlg.getByRole('button', { name: 'Add to pages' }).click();
  await expectFound(page, 'ABC0008', '1 of 1', 'Page 3');
  await expectFound(page, 'ABC0007', '1 of 1', 'Page 2');
});

test('header with file name and undo', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const dlg = await tool(page, 'Header & footer…');
  await dlg.getByLabel('Text', { exact: true }).fill('{file} — draft');
  await dlg.getByLabel('Position').selectOption('top-center');
  await dlg.getByRole('button', { name: 'Add to pages' }).click();
  await expectFound(page, 'three-pages.pdf — draft', '1 of 3');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectFound(page, 'three-pages.pdf — draft', 'No results');
});
