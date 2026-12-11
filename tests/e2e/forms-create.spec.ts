import { test, expect, type Page } from '@playwright/test';
import { drag, openFixture, toClient } from './helpers';

async function formsTab(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Forms' }).click();
}

async function addField(page: Page, type: string, at: [number, number][], fill: (dlg: ReturnType<Page['getByRole']>) => Promise<void>, size?: [number, number]) {
  await page.getByRole('toolbar').getByRole('button', { name: 'Add field', exact: true }).click();
  await page.getByRole('menuitem', { name: type, exact: true }).click();
  await drag(page, 0, at, { size });
  const dlg = page.getByRole('dialog', { name: /^New .* field$|^New radio button$|^New checkbox$|^New signature box$/ });
  await expect(dlg).toBeVisible();
  await fill(dlg);
  await dlg.getByRole('button', { name: 'Create field' }).click();
}

async function saveReopen(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  const bytes = Buffer.concat(chunks);
  await page.setInputFiles('input[type=file]', { name: 'f.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('f.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('tab', { name: 'Forms' }).click();
  return bytes;
}

test('create text field and fill it', async ({ page }) => {
  await formsTab(page);
  await expect(page.getByText('This PDF has no form fields')).toBeVisible();
  await addField(page, 'Text', [[100, 300], [300, 322]], async (dlg) => dlg.getByLabel('Field name').fill('Full name'));
  const input = page.getByLabel('Full name', { exact: true });
  await expect(input).toBeVisible();
  await input.fill('Ada');
  await input.press('Enter');
  await saveReopen(page);
  await expect(page.getByLabel('Full name', { exact: true })).toHaveValue('Ada');
});

test('create dropdown with options', async ({ page }) => {
  await formsTab(page);
  await addField(page, 'Dropdown', [[100, 300], [250, 322]], async (dlg) => {
    await dlg.getByLabel('Field name').fill('Colour');
    await dlg.getByLabel('Options (one per line)').fill('Red\nGreen\nBlue');
  });
  const sel = page.getByLabel('Colour', { exact: true });
  await expect(sel.locator('option')).toHaveText(['', 'Red', 'Green', 'Blue']);
  await sel.selectOption('Green');
  await saveReopen(page);
  await expect(page.getByLabel('Colour', { exact: true })).toHaveValue('Green');
});

test('radio group with three buttons', async ({ page }) => {
  await formsTab(page);
  for (const [i, v] of ['S', 'M', 'L'].entries()) {
    await addField(page, 'Radio button', [[100 + i * 40, 300], [116 + i * 40, 316]], async (dlg) => {
      await dlg.getByLabel('Group name').fill('Size');
      await dlg.getByLabel('Value').fill(v);
    });
    await expect(page.getByLabel(`Size: ${v}`, { exact: true })).toBeVisible();
  }
  await page.getByLabel('Size: M', { exact: true }).check();
  await saveReopen(page);
  await expect(page.getByLabel('Size: M', { exact: true })).toBeChecked();
  await expect(page.getByLabel('Size: L', { exact: true })).not.toBeChecked();
});

test('checkbox and signature box', async ({ page }) => {
  await formsTab(page);
  await addField(page, 'Checkbox', [[100, 300], [116, 316]], async (dlg) => {
    await dlg.getByLabel('Field name').fill('Agree');
    await dlg.getByLabel('Checked by default').check();
  });
  await expect(page.getByLabel('Agree', { exact: true })).toBeChecked();
  await addField(page, 'Signature box', [[100, 400], [300, 450]], async (dlg) => dlg.getByLabel('Field name').fill('Sign here'));
  const bytes = await saveReopen(page);
  expect(/\/FT\s*\/Sig/.test(bytes.toString('latin1'))).toBe(true);
  await expect(page.getByLabel('Agree', { exact: true })).toBeChecked();
});

test('duplicate name refused', async ({ page }) => {
  await formsTab(page);
  await addField(page, 'Text', [[100, 300], [300, 322]], async (dlg) => dlg.getByLabel('Field name').fill('Name'));
  await page.getByRole('toolbar').getByRole('button', { name: 'Add field', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Text', exact: true }).click();
  await drag(page, 0, [[100, 400], [300, 422]]);
  const dlg = page.getByRole('dialog', { name: 'New text field' });
  await dlg.getByLabel('Field name').fill('Name');
  await dlg.getByRole('button', { name: 'Create field' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('A field named “Name” already exists.');
});

test('field on rotated page lands where it was drawn', async ({ page }) => {
  await formsTab(page, 'rotated.pdf');
  await addField(page, 'Text', [[300, 200], [500, 230]], async (dlg) => dlg.getByLabel('Field name').fill('Here'), [792, 612]);
  const box = (await page.getByLabel('Here', { exact: true }).boundingBox())!;
  const [x0, y0] = await toClient(page, 0, [300, 200], [792, 612]);
  const [x1, y1] = await toClient(page, 0, [500, 230], [792, 612]);
  expect(Math.abs(box.x - x0)).toBeLessThan(4);
  expect(Math.abs(box.y - y0)).toBeLessThan(4);
  expect(Math.abs(box.x + box.width - x1)).toBeLessThan(4);
  expect(Math.abs(box.y + box.height - y1)).toBeLessThan(4);
});

test('creating a field is one undo step', async ({ page }) => {
  await formsTab(page);
  await addField(page, 'Text', [[100, 300], [300, 322]], async (dlg) => dlg.getByLabel('Field name').fill('Temp'));
  await expect(page.getByLabel('Temp', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByLabel('Temp', { exact: true })).toHaveCount(0);
});
