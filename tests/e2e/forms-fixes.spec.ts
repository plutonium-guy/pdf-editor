import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import type * as PdfLib from 'pdf-lib';
import { drag, openFixture } from './helpers';
const { PDFDocument, PDFName, PDFDict } = createRequire(import.meta.url)('pdf-lib/cjs/index.js') as typeof PdfLib;

async function forms(page: Page, name: string) {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Forms' }).click();
}

async function addField(page: Page, type: string, at: [number, number][], fill: (dlg: ReturnType<Page['getByRole']>) => Promise<void>) {
  await page.getByRole('toolbar').getByRole('button', { name: 'Add field', exact: true }).click();
  await page.getByRole('menuitem', { name: type, exact: true }).click();
  await drag(page, 0, at);
  const dlg = page.getByRole('dialog');
  await fill(dlg);
  await dlg.getByRole('button', { name: 'Create field' }).click();
}

async function savedBytes(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

test('non-Latin options and values work', async ({ page }) => {
  await forms(page, 'three-pages.pdf');
  await addField(page, 'List', [[100, 300], [260, 360]], async (dlg) => {
    await dlg.getByLabel('Field name').fill('Город');
    await dlg.getByLabel('Options (one per line)').fill('Москва\nКиїв');
  });
  await expect(page.getByLabel('Город', { exact: true }).locator('option')).toHaveText(['Москва', 'Київ']);
  await addField(page, 'Text', [[100, 400], [300, 422]], async (dlg) => {
    await dlg.getByLabel('Field name').fill('Greek');
    await dlg.getByLabel('Default value').fill('Ελληνικά');
  });
  await expect(page.getByLabel('Greek', { exact: true })).toHaveValue('Ελληνικά');
  const pdf = await PDFDocument.load(await savedBytes(page));
  const af = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  expect(String(af.get(PDFName.of('NeedAppearances')))).toBe('true');
});

test('rename a dotted field name keeps its parent', async ({ page }) => {
  await forms(page, 'three-pages.pdf');
  await addField(page, 'Text', [[100, 300], [300, 322]], async (dlg) => dlg.getByLabel('Field name').fill('Address.City'));
  await page.getByRole('button', { name: 'Edit fields' }).click();
  await page.locator('.field-edit-box[data-name="Address.City"]').dblclick();
  const dlg = page.getByRole('dialog', { name: 'Edit text field' });
  await dlg.getByLabel('Field name').fill('Address.Town');
  await dlg.getByRole('button', { name: 'Save field' }).click();
  await expect(page.locator('.field-edit-box[data-name="Address.Town"]')).toBeVisible();
  await dlg.waitFor({ state: 'detached' });
  await page.locator('.field-edit-box[data-name="Address.Town"]').dblclick();
  await page.getByRole('dialog', { name: 'Edit text field' }).getByLabel('Field name').fill('Elsewhere.Town');
  await page.getByRole('dialog', { name: 'Edit text field' }).getByRole('button', { name: 'Save field' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit text field' }).getByRole('alert')).toContainText('Only the last part');
});

test('moving a widget on page 2 leaves page 1 alone', async ({ page }) => {
  await forms(page, 'multi-widget.pdf');
  await page.getByRole('button', { name: 'Edit fields' }).click();
  const boxes = page.locator('.field-edit-box[data-name="Date"]');
  await expect(boxes).toHaveCount(2);
  await boxes.nth(1).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300); // paging redraws the boxes
  await expect(boxes).toHaveCount(2);
  const p1 = (await boxes.nth(0).boundingBox())!;
  const b = (await boxes.nth(1).boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 120, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /move field/i);
  await expect.poll(async () => ((await boxes.nth(1).boundingBox())?.x ?? 0) - b.x).toBeGreaterThan(80);
  expect(Math.abs(((await boxes.nth(0).boundingBox())!.x) - p1.x)).toBeLessThan(2);
});

test('lowering maximum length on a filled field', async ({ page }) => {
  await forms(page, 'three-pages.pdf');
  await addField(page, 'Text', [[100, 300], [300, 322]], async (dlg) => {
    await dlg.getByLabel('Field name').fill('Code');
    await dlg.getByLabel('Default value').fill('Hello world');
  });
  await page.getByRole('button', { name: 'Edit fields' }).click();
  await page.locator('.field-edit-box[data-name="Code"]').dblclick();
  const dlg = page.getByRole('dialog', { name: 'Edit text field' });
  await dlg.getByLabel('Default value').fill('Hi');
  await dlg.getByLabel('Maximum length').fill('5');
  await dlg.getByRole('button', { name: 'Save field' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /edit field/i);
  await page.getByRole('button', { name: 'Edit fields' }).click();
  await expect(page.getByLabel('Code', { exact: true })).toHaveValue('Hi');
});

test('a page link changed to a web address loses its page target', async ({ page }) => {
  await openFixture(page, 'links.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Link', exact: true }).click();
  await page.locator('.link-box[title="Page 2"]').click();
  const dlg = page.getByRole('dialog', { name: 'Edit link' });
  await dlg.getByRole('radio', { name: 'Web' }).check();
  await dlg.getByLabel('Web address').fill('example.net');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(page.locator('.link-box[title="https://example.net/"]')).toHaveCount(1);
  const pdf = await PDFDocument.load(await savedBytes(page));
  const annots = pdf.getPage(0).node.Annots()!.asArray().map((r) => pdf.context.lookup(r) as PdfLib.PDFDict);
  const net = annots.find((a) => a.lookupMaybe(PDFName.of('A'), PDFDict)?.toString().includes('example.net'))!;
  expect(net.get(PDFName.of('Dest'))).toBeUndefined();
});
