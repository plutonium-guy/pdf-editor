import { test, expect, type Page } from '@playwright/test';
import { drag, openFixture } from './helpers';

async function tool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name }).click();
  return page.getByRole('dialog');
}
async function saveReopen(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  await page.setInputFiles('input[type=file]', { name: 'o.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(chunks) });
  await expect(page.getByTestId('doc-title')).toHaveText('o.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}
const outlineTitles = (page: Page) => page.locator('.outline button').allTextContents();

test('add and reorder bookmarks', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  let dlg = await tool(page, 'Bookmarks…');
  await dlg.getByRole('button', { name: 'Add bookmark' }).click();
  await dlg.getByLabel('Bookmark title').last().fill('Intro');
  await dlg.getByRole('button', { name: 'Add bookmark' }).click();
  await dlg.getByLabel('Bookmark title').last().fill('Second');
  await dlg.getByLabel('Page').last().fill('2');
  await dlg.getByRole('button', { name: 'Move up' }).last().click();
  await dlg.getByRole('button', { name: 'Save bookmarks' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /bookmarks/i);
  await page.getByRole('tab', { name: 'Outline' }).click();
  await expect.poll(() => outlineTitles(page)).toEqual(['Second', 'Intro']);
  await saveReopen(page);
  await page.getByRole('tab', { name: 'Outline' }).click();
  await expect.poll(() => outlineTitles(page)).toEqual(['Second', 'Intro']);
  dlg = await tool(page, 'Bookmarks…');
  await expect(dlg.getByLabel('Page').first()).toHaveValue('2');
});

test('edit and clear document properties', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  let dlg = await tool(page, 'Document properties…');
  await dlg.getByLabel('Title').fill('Quarterly report');
  await dlg.getByLabel('Author').fill('Ada');
  await dlg.getByRole('button', { name: 'Save properties' }).click();
  await saveReopen(page);
  dlg = await tool(page, 'Document properties…');
  await expect(dlg.getByLabel('Title')).toHaveValue('Quarterly report');
  await expect(dlg.getByLabel('Author')).toHaveValue('Ada');
  await dlg.getByRole('button', { name: 'Clear all' }).click();
  await dlg.getByRole('button', { name: 'Save properties' }).click();
  await saveReopen(page);
  dlg = await tool(page, 'Document properties…');
  await expect(dlg.getByLabel('Title')).toHaveValue('');
  await expect(dlg.getByLabel('Author')).toHaveValue('');
});

test('after applying redactions, offers to remove bookmarks and properties', async ({ page }) => {
  await openFixture(page, 'outline.pdf');
  await page.getByRole('tab', { name: 'Redact' }).click();
  await drag(page, 0, [[60, 60], [300, 120]]);
  await page.getByRole('toolbar').getByRole('button', { name: /Apply redactions/ }).click();
  await page.getByRole('dialog', { name: /^Apply 1 redaction/ }).getByRole('button', { name: 'Apply redactions' }).click();
  const dlg = page.getByRole('dialog', { name: 'Also clean up document details?' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Remove them' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /document details/i);
  await expect(page.getByRole('tab', { name: 'Outline' })).toBeHidden();
});

test('apply and save offers the cleanup before the file is saved', async ({ page }) => {
  await openFixture(page, 'outline.pdf');
  await page.getByRole('tab', { name: 'Redact' }).click();
  await drag(page, 0, [[60, 60], [300, 120]]);
  const events: string[] = [];
  page.on('download', () => events.push('download'));
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog', { name: /not applied/ }).getByRole('button', { name: 'Apply and save' }).click();
  await page.getByRole('dialog', { name: 'Also clean up document details?' }).waitFor();
  events.push('cleanup offered');
  await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog', { name: 'Also clean up document details?' }).getByRole('button', { name: 'Remove them' }).click(),
  ]);
  expect(events).toEqual(['cleanup offered', 'download']);
});

test('redacting a protected file says details were not checked', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await pw.getByLabel('Password').fill('secret');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('tab', { name: 'Redact' }).click();
  await drag(page, 0, [[60, 60], [300, 120]]);
  await page.getByRole('toolbar').getByRole('button', { name: /Apply redactions/ }).click();
  await page.getByRole('dialog', { name: /^Apply 1 redaction/ }).getByRole('button', { name: 'Apply redactions' }).click();
  await expect(page.getByTestId('toast')).toContainText('weren’t checked');
});
