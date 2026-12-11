import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function open(page: Page, name: string) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', `tests/fixtures/${name}`);
}

async function downloadedBytes(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: dl.suggestedFilename(), bytes: readFileSync((await dl.path())!) };
}

test('save downloads a valid pdf', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
  const { name, bytes } = await downloadedBytes(page, () => page.getByRole('button', { name: 'Save' }).click());
  expect(name).toBe('three-pages.pdf');
  expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
  await page.setInputFiles('input[type=file]', { name: 'resaved.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('resaved.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('⌘S triggers save', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
  const { bytes } = await downloadedBytes(page, () => page.keyboard.press('ControlOrMeta+s'));
  expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
});

test('encrypted file saves with its password kept', async ({ page }) => {
  await open(page, 'encrypted.pdf');
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await pw.getByLabel('Password').fill('secret');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-count')).toHaveText('3');
  const { bytes } = await downloadedBytes(page, () => page.getByRole('button', { name: 'Save' }).click());
  await page.setInputFiles('input[type=file]', { name: 'again.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('dialog', { name: 'This PDF is password-protected' })).toBeVisible();
});

test('save is disabled with no document', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
});
