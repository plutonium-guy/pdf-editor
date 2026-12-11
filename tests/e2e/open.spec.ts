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

test('corrupt file offers repair; cancelling leaves nothing open', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/corrupt.pdf');
  const dlg = page.getByRole('dialog', { name: 'This PDF looks damaged' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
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
  await expect(page.getByTestId('toast')).toHaveText('Opened the first file. To combine files, use Pages › Add files.');
});

test('theme follows system', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

/** Makes File.arrayBuffer() slow for files whose name matches, to widen race windows. */
async function slowRead(page: Page, nameRe: string, ms: number) {
  await page.evaluate(([re, ms]) => {
    const orig = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function (this: File) {
      if (new RegExp(re as string).test(this.name)) await new Promise((r) => setTimeout(r, ms as number));
      return orig.call(this);
    };
  }, [nameRe, ms] as const);
}

test('cancel during password attempt keeps the previous document', async ({ page }) => {
  await page.setInputFiles('input[type=file]', 'tests/fixtures/rotated.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('1');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await slowRead(page, 'encrypted', 600);
  await dialog.getByLabel('Password').fill('secret');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(900);
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
  // The engine must still be on rotated.pdf: search finds its text, not the encrypted file's.
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByRole('searchbox', { name: 'Search document' }).fill('Rotated');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 1');
  await page.getByRole('searchbox', { name: 'Search document' }).fill('alpha');
  await expect(page.getByTestId('search-count')).toHaveText('No results');
});

test('last opened file wins when an earlier one is slow to read', async ({ page }) => {
  await slowRead(page, 'big', 700);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/big.pdf');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await page.waitForTimeout(1200);
  await expect(page.getByTestId('doc-title')).toHaveText('three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('shows an opening indicator while a file loads', async ({ page }) => {
  await slowRead(page, 'big', 800);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/big.pdf');
  await expect(page.getByTestId('opening')).toBeVisible();
  await expect(page.getByTestId('page-count')).toHaveText('500');
  await expect(page.getByTestId('opening')).toBeHidden();
});

test('engine that fails to load shows a lasting error', async ({ page, context }) => {
  // context-level route: the request comes from the engine worker
  await context.route('**/engine/pdfium.wasm', (r) => r.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('The PDF engine failed to load');
});
