import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, drag, openFixture } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });

async function annotate(page: Page) {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
}

test('whiteout covers text and is undoable', async ({ page }) => {
  await annotate(page);
  // "Page 1 alpha" sits around (72…210, 70…92)
  expect(await countPixels(page, 0, [72, 70, 140, 24], 'dark')).toBeGreaterThan(50);
  await tool(page, 'Whiteout').click();
  await expect(page.getByTestId('toast')).toContainText('covers content');
  await drag(page, 0, [[66, 62], [230, 98]]);
  await expect.poll(() => countPixels(page, 0, [72, 70, 140, 24], 'nonwhite')).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => countPixels(page, 0, [72, 70, 140, 24], 'dark')).toBeGreaterThan(50);
});

test('custom stamp with author and date', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Stamp').click();
  await page.getByRole('menuitem', { name: 'Custom stamp…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Custom stamp' });
  await dlg.getByLabel('Stamp text').fill('Paid');
  await dlg.getByLabel('By').fill('Ada');
  await dlg.getByLabel('Date').selectOption('date');
  await dlg.getByRole('button', { name: 'Green' }).click();
  await dlg.getByRole('button', { name: 'Use stamp' }).click();
  await clickAt(page, 0, [300, 400]);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /add stamp/i);
  await expect.poll(() => countPixels(page, 0, [225, 378, 150, 44], 'nonwhite')).toBeGreaterThan(300);
  // remembered in the stamp menu
  await tool(page, 'Stamp').click();
  await expect(page.getByRole('menuitem', { name: /^Paid/ })).toBeVisible();
  await page.keyboard.press('Escape'); // close the menu
  await page.keyboard.press('Escape'); // clear the selection: the comments list shows
  await expect(page.getByRole('list', { name: 'Comments' }).getByText(/Paid\s*by Ada · \d{4}-\d{2}-\d{2}/)).toBeVisible();
});

test('typed signature styles load', async ({ page }) => {
  await annotate(page);
  await page.getByRole('tab', { name: 'Sign' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Add signature', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Add signature' });
  await dlg.getByRole('tab', { name: 'Type' }).click();
  await dlg.getByLabel('Your name').fill('Ada Lovelace');
  const styles = dlg.getByRole('radiogroup', { name: 'Style' }).getByRole('radio');
  await expect.poll(() => styles.count()).toBeGreaterThanOrEqual(10);
  await expect.poll(() => page.evaluate(() => document.fonts.check('40px "Great Vibes"'))).toBe(true);
  await styles.filter({ hasText: '' }).nth(3).click();
  await dlg.getByRole('button', { name: 'Place' }).click();
  await clickAt(page, 0, [300, 500]);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /add (image|signature)/i);
});
