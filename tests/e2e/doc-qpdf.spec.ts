import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

async function tool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name }).click();
}

async function download(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return { name: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

test('compress downloads a smaller (or same) file and reports sizes', async ({ page }) => {
  await openFixture(page, 'big.pdf');
  const { name, bytes } = await download(page, () => tool(page, 'Compress…'));
  expect(name).toBe('big.pdf');
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
  await expect(page.getByTestId('toast')).toContainText(/→|already compact/);
});

test('protect with a password, then the saved file asks for it', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await tool(page, 'Protect with password…');
  const dlg = page.getByRole('dialog', { name: 'Protect with password' });
  await dlg.getByLabel('Password', { exact: true }).fill('pw1234');
  await dlg.getByLabel('Confirm password').fill('pw1234');
  await dlg.getByLabel('Allow printing').uncheck();
  await dlg.getByRole('button', { name: 'Protect' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /protect/i);
  const { bytes } = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  await page.setInputFiles('input[type=file]', { name: 'p.pdf', mimeType: 'application/pdf', buffer: bytes });
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await expect(pw).toBeVisible();
  await pw.getByLabel('Password').fill('pw1234');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
});

test('remove the password', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await pw.getByLabel('Password').fill('secret');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await tool(page, 'Remove password');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /remove password/i);
  const { bytes } = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  await page.setInputFiles('input[type=file]', { name: 'u.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('u.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
});

test('a damaged file offers repair', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/corrupt.pdf');
  const dlg = page.getByRole('dialog', { name: 'This PDF looks damaged' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Try to repair' }).click();
  await expect(page.getByTestId('toast')).toContainText('couldn’t be repaired');
});
