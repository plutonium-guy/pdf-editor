import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fixture = (name: string) => readFileSync(`tests/fixtures/${name}`);

/** Dispatches a drop of the given files (name → bytes) onto the drop zone. */
async function dropFiles(page: Page, files: { name: string; bytes: number[] }[]) {
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: 'application/pdf' }));
    const target = document.querySelector('[data-testid=dropzone]')!;
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files);
}

const asDrop = (name: string) => ({ name, bytes: [...fixture(name)] });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('empty state shows drop zone', async ({ page }) => {
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open file' })).toBeVisible();
});

test('ribbon shows all tabs with View active', async ({ page }) => {
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['View', 'Annotate', 'Sign', 'Forms', 'Pages', 'Redact']);
  await expect(page.getByRole('tab', { name: 'View' })).toHaveAttribute('aria-selected', 'true');
});

test('opens via file input', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('doc-title')).toHaveText('three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
  await expect(page.getByTestId('dropzone')).toBeHidden();
});

test('opens via drag and drop', async ({ page }) => {
  await dropFiles(page, [asDrop('mixed-sizes.pdf')]);
  await expect(page.getByTestId('doc-title')).toHaveText('mixed-sizes.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('opens corrupt file with error', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/corrupt.pdf');
  await expect(page.getByTestId('toast')).toHaveText("Couldn't open this file — it isn't a valid PDF.");
  await expect(page.getByTestId('dropzone')).toBeVisible();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('rejects too-large file before reading', async ({ page }) => {
  await page.evaluate(() => {
    const file = new File([new Uint8Array(4)], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 200 * 1024 * 1024 + 1 });
    Object.defineProperty(file, 'arrayBuffer', { value: () => { throw new Error('must not read'); } });
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    document.querySelector('[data-testid=dropzone]')!.dispatchEvent(ev);
  });
  await expect(page.getByTestId('toast')).toHaveText('This file is too large (max 200 MB).');
});

test('password retry', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Password').fill('nope');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(dialog.getByText('Wrong password')).toBeVisible();
  await dialog.getByLabel('Password').fill('secret');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('password cancel returns to empty state', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('dropzone')).toBeVisible();
});

test('drop replaces document', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/outline.pdf');
  await expect(page.getByTestId('doc-title')).toHaveText('outline.pdf');
  await dropFiles(page, [asDrop('rotated.pdf')]);
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('1');
});

test('multiple files opens first with toast', async ({ page }) => {
  await dropFiles(page, [asDrop('rotated.pdf'), asDrop('three-pages.pdf')]);
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
  await expect(page.getByTestId('toast')).toHaveText('Opened first file; merge comes in Pages tab.');
});

test('theme follows system', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
