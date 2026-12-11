import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import type * as PdfLib from 'pdf-lib';
// pdf-lib's ESM build doesn't load under Playwright's Node loader; use the CommonJS build.
const { PDFDocument, PDFName, PDFArray, PDFDict } = createRequire(import.meta.url)('pdf-lib/cjs/index.js') as typeof PdfLib;
import { openFixture } from './helpers';

const fieldBox = (page: Page, name: string) => page.locator(`.field-edit-box[data-name="${name}"]`);

async function editMode(page: Page) {
  await openFixture(page, 'form.pdf');
  await page.getByRole('tab', { name: 'Forms' }).click();
  await page.getByRole('button', { name: 'Edit fields' }).click();
  await expect(page.getByRole('button', { name: 'Edit fields' })).toHaveAttribute('aria-pressed', 'true');
  await expect(fieldBox(page, 'name')).toBeVisible();
}

async function leaveEdit(page: Page) {
  await page.getByRole('button', { name: 'Edit fields' }).click();
}

async function savedBytes(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

test('move and resize field', async ({ page }) => {
  await editMode(page);
  const b = (await fieldBox(page, 'name').boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 80, b.y + b.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /move field/i);
  await expect.poll(async () => ((await fieldBox(page, 'name').boundingBox())?.x ?? 0) - b.x).toBeGreaterThan(50);
  const m = (await fieldBox(page, 'name').boundingBox())!;
  const handle = fieldBox(page, 'name').locator('.handle');
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 100, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /move field/i);
  await expect.poll(async () => ((await fieldBox(page, 'name').boundingBox())?.width ?? 0) - m.width).toBeGreaterThan(60);
  await leaveEdit(page);
  const input = (await page.getByLabel('name', { exact: true }).boundingBox())!;
  expect(Math.abs(input.x - (b.x + 60))).toBeLessThan(6);
});

test('rename field and change options', async ({ page }) => {
  await editMode(page);
  await fieldBox(page, 'color').dblclick();
  const dlg = page.getByRole('dialog', { name: 'Edit dropdown field' });
  await expect(dlg.getByLabel('Field name')).toHaveValue('color');
  await expect(dlg.getByLabel('Options (one per line)')).toHaveValue('Red\nGreen\nBlue');
  await dlg.getByLabel('Field name').fill('colour');
  await dlg.getByLabel('Options (one per line)').fill('Red\nGreen\nBlue\nBlack');
  await dlg.getByRole('button', { name: 'Save field' }).click();
  await expect(fieldBox(page, 'colour')).toBeVisible();
  await leaveEdit(page);
  await expect(page.getByLabel('colour', { exact: true }).locator('option')).toHaveText(['', 'Red', 'Green', 'Blue', 'Black']);
});

test('delete field and undo', async ({ page }) => {
  await editMode(page);
  await fieldBox(page, 'notes').click();
  await page.keyboard.press('Delete');
  await expect(fieldBox(page, 'notes')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(fieldBox(page, 'notes')).toBeVisible();
});

test('custom tab order', async ({ page }) => {
  await editMode(page);
  await page.getByRole('button', { name: 'Tab order' }).click();
  await page.getByRole('menuitem', { name: 'Custom…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Tab order' });
  const items = dlg.getByRole('listitem');
  await expect(items.first()).toContainText('name');
  const color = items.filter({ hasText: 'color' });
  for (let i = 0; i < 6; i++) await color.getByRole('button', { name: 'Move up' }).click();
  await expect(items.first()).toContainText('color');
  await dlg.getByRole('button', { name: 'Save order' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /custom tab order/i);
  const pdf = await PDFDocument.load(await savedBytes(page));
  const annots = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const first = pdf.context.lookup(annots.get(0) as PdfLib.PDFRef, PDFDict);
  const t = first.lookup(PDFName.of('T')) ?? (first.lookup(PDFName.of("Parent"), PDFDict) as PdfLib.PDFDict).lookup(PDFName.of('T'));
  expect((t as PdfLib.PDFString).decodeText()).toBe('color');
  expect(pdf.getPage(0).node.get(PDFName.of('Tabs'))).toBeUndefined();
});

test('tab order by rows sets /Tabs /R', async ({ page }) => {
  await editMode(page);
  await page.getByRole('button', { name: 'Tab order' }).click();
  await page.getByRole('menuitem', { name: 'By rows' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /tab order/i);
  const pdf = await PDFDocument.load(await savedBytes(page));
  expect(String(pdf.getPage(0).node.get(PDFName.of('Tabs')))).toBe('/R');
});
