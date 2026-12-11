import { test, expect, type Page } from '@playwright/test';
import { clickAt, openFixture } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });

async function download(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

async function addTextBox(page: Page, text: string) {
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Text box').click();
  await clickAt(page, 0, [100, 300]);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await box.fill(text);
  await box.press('ControlOrMeta+Enter');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /add text box/i);
}

test('new text is set in an embedded font', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await addTextBox(page, 'Embedded Ş');
  const bytes = await download(page);
  expect(bytes.includes(Buffer.from('FontFile2'))).toBe(true);
  expect(bytes.includes(Buffer.from('LiberationSans'))).toBe(true);
});

test('font picker changes text box font', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await addTextBox(page, 'Pick me');
  await tool(page, 'Select').click();
  await clickAt(page, 0, [110, 310]);
  const font = page.getByRole('combobox', { name: 'Font', exact: true });
  await expect(font).toBeVisible();
  await expect(font.locator('option', { hasText: 'PT Serif' })).toHaveCount(1);
  await font.selectOption('PT Serif');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const bytes = await download(page);
  expect(bytes.includes(Buffer.from('PTSerif'))).toBe(true);
});
