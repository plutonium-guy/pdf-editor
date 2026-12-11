import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openFixture } from './helpers';

const photo = readFileSync('tests/fixtures/photo.png');

test('create pdf from images', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', [
    { name: 'a.png', mimeType: 'image/png', buffer: photo },
    { name: 'b.png', mimeType: 'image/png', buffer: photo },
  ]);
  const dlg = page.getByRole('dialog', { name: 'Create PDF from images' });
  await expect(dlg.getByRole('listitem')).toHaveText([/a\.png/, /b\.png/]);
  await dlg.getByRole('button', { name: 'Move down' }).first().click();
  await expect(dlg.getByRole('listitem')).toHaveText([/b\.png/, /a\.png/]);
  await dlg.getByLabel('Page size').selectOption('a4');
  await dlg.getByRole('button', { name: 'Create PDF' }).click();
  await expect(page.getByTestId('doc-title')).toHaveText('images.pdf');
  await expect(page.getByTestId('page-1')).toBeAttached();
  await expect(page.locator('.app')).toHaveAttribute('data-dirty', 'true');
});

test('add image pages in Pages tab', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Pages' }).click();
  await page.setInputFiles('input[aria-label="Add PDF files"]', { name: 'p.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByRole('listbox', { name: 'Pages' }).getByRole('option')).toHaveCount(4);
});
