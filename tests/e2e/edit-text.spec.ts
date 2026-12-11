import { test, expect, type Page } from '@playwright/test';
import { clickAt, openFixture } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Edit text' });
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search document' });

async function startEditing(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Edit text').click();
}

async function expectCount(page: Page, q: string, want: string) {
  if (!(await searchBox(page).isVisible())) {
    await page.locator('.canvas-area').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('ControlOrMeta+f');
  }
  await searchBox(page).fill(q);
  await expect(page.getByTestId('search-count')).toHaveText(want);
}

test('edit text in place and save round-trip', async ({ page }) => {
  await startEditing(page);
  await clickAt(page, 0, [110, 82]);
  await expect(editor(page)).toHaveValue('Page 1 alpha');
  await editor(page).fill('Page one beta');
  await editor(page).press('Enter');
  await expect(editor(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /edit text/i);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  await page.setInputFiles('input[type=file]', { name: 'e.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(chunks) });
  await expect(page.getByTestId('doc-title')).toHaveText('e.pdf');
  await expectCount(page, 'Page one beta', '1 of 1');
  await expectCount(page, 'Page 1 alpha', 'No results');
});

test('font replacement prompt', async ({ page }) => {
  await startEditing(page);
  await clickAt(page, 0, [110, 82]);
  await editor(page).fill('Şehir');
  await editor(page).press('Enter');
  const dlg = page.getByRole('dialog', { name: /has no “Ş”/ });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: /Use Liberation Sans/ }).click();
  await expect(editor(page)).toBeHidden();
  await expectCount(page, 'Şehir', '1 of 1');
});

test('undo text edit', async ({ page }) => {
  await startEditing(page);
  await clickAt(page, 0, [110, 82]);
  await editor(page).fill('Changed line');
  await editor(page).press('Enter');
  await expect(editor(page)).toBeHidden();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectCount(page, 'Page 1 alpha', '1 of 1');
  await expectCount(page, 'Changed line', 'No results');
});

test('edit text style: size, bold and colour', async ({ page }) => {
  await startEditing(page);
  await clickAt(page, 0, [110, 82]);
  const bar = page.getByRole('toolbar', { name: 'Text style' });
  await bar.getByRole('button', { name: 'Bold' }).click();
  await bar.getByRole('button', { name: 'Red' }).click();
  await expect(editor(page)).toBeFocused();
  await editor(page).press('Enter');
  await expect(editor(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /edit text/i);
  const { countPixels } = await import('./helpers');
  await expect.poll(() => countPixels(page, 0, [70, 65, 200, 30], 'red')).toBeGreaterThan(100);
});

test('edit text is snappy', async ({ page }) => {
  await startEditing(page);
  await clickAt(page, 0, [110, 82]);
  await editor(page).fill('Quick');
  const t0 = Date.now();
  await editor(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /edit text/i);
  expect(Date.now() - t0).toBeLessThan(500);
});

test('scanned page hint', async ({ page }) => {
  await startEditing(page, 'scan.pdf');
  await clickAt(page, 0, [250, 200]);
  await expect(page.getByTestId('toast')).toHaveText('This page has no editable text (it may be a scan).');
  await expect(editor(page)).toHaveCount(0);
});

/** A cheap fingerprint of page 0's rendered pixels. */
async function pageHash(page: Page) {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid=page-0]')!;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
    return h;
  });
}

test('edit that would reflow other lines asks first; cancel leaves the page untouched', async ({ page }) => {
  await startEditing(page, 'real-text.pdf');
  const before = await pageHash(page);
  await clickAt(page, 0, [120, 427]);
  await expect(editor(page)).toHaveValue('Plain editable line');
  await editor(page).fill('Plain edited line');
  await editor(page).press('Enter');
  const dlg = page.getByRole('dialog', { name: 'Other lines will change spacing' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.waitForTimeout(300);
  expect(await pageHash(page)).toBe(before);
});

test('edit anyway applies, and undo restores the page exactly', async ({ page }) => {
  await startEditing(page, 'real-text.pdf');
  const before = await pageHash(page);
  await clickAt(page, 0, [120, 427]);
  await editor(page).fill('Plain edited line');
  await editor(page).press('Enter');
  await page.getByRole('dialog', { name: 'Other lines will change spacing' }).getByRole('button', { name: 'Edit anyway' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /edit text/i);
  await expectCount(page, 'Plain edited line', '1 of 1');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => pageHash(page), { timeout: 5000 }).toBe(before);
});

test('rotated text opens a readable editor; invisible OCR text does not open', async ({ page }) => {
  await startEditing(page, 'real-text.pdf');
  await clickAt(page, 0, [493, 400]);
  await expect(editor(page)).toHaveValue('Rotated line');
  const fontSize = await editor(page).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(fontSize).toBeGreaterThan(8);
  await editor(page).press('Escape');
  await clickAt(page, 0, [150, 389]);
  await expect(editor(page)).toHaveCount(0);
});
