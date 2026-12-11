import { test, expect, type Page } from '@playwright/test';
import { drag, openFixture } from './helpers';

test('detect fields', async ({ page }) => {
  await openFixture(page, 'blank-form.pdf');
  await page.getByRole('tab', { name: 'Forms' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Detect fields' }).click();
  const found = page.locator('.detect-box');
  await expect(found).toHaveCount(4);
  await found.nth(1).getByRole('checkbox').uncheck();
  await page.getByRole('button', { name: 'Add 3 fields' }).click();
  await expect(page.locator('.form-field')).toHaveCount(3);
  await expect(page.locator('.form-checkbox')).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.form-field')).toHaveCount(0);
});

test('detect finds nothing on a page that already has its fields', async ({ page }) => {
  await openFixture(page, 'form.pdf');
  await page.getByRole('tab', { name: 'Forms' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Detect fields' }).click();
  await expect(page.getByTestId('toast')).toHaveText('No new fields found.');
});

async function saveReopen(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  await page.setInputFiles('input[type=file]', { name: 'l.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(chunks) });
  await expect(page.getByTestId('doc-title')).toHaveText('l.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}

test('link to a page', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Link', exact: true }).click();
  await drag(page, 0, [[72, 300], [250, 325]]);
  const dlg = page.getByRole('dialog', { name: 'Add link' });
  await dlg.getByRole('radio', { name: 'Page' }).check();
  await dlg.getByLabel('Page number').fill('3');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(page.locator('.link-box[title="Page 3"]')).toHaveCount(1);
  await saveReopen(page);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Link', exact: true }).click();
  await expect(page.locator('.link-box[title="Page 3"]')).toHaveCount(1);
});

test('retarget a web link to a page', async ({ page }) => {
  await openFixture(page, 'links.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Link', exact: true }).click();
  await page.locator('.link-box[title="https://example.com/"]').click();
  const dlg = page.getByRole('dialog', { name: 'Edit link' });
  await dlg.getByRole('radio', { name: 'Page' }).check();
  await dlg.getByLabel('Page number').fill('2');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(page.locator('.link-box[title="Page 2"]')).toHaveCount(2);
});
