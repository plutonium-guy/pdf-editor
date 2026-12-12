import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { clickAt, countPixels, openFixture } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });

async function selectionAspect(page: Page) {
  const b = await page.locator('.annot-selection').boundingBox();
  return !b ? 'none' : b.width > b.height ? 'wide' : 'tall';
}

test('insert image, rotate and undo', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool(page, 'Insert image').click()]);
  await chooser.setFiles('tests/fixtures/photo.png');
  await expect(page.locator('.annot-selection')).toBeVisible();
  await expect.poll(() => selectionAspect(page)).toBe('wide');
  await expect.poll(() => countPixels(page, 0, [0, 300, 612, 200], 'red')).toBeGreaterThan(200);
  await page.getByRole('button', { name: 'Rotate 90°' }).click();
  await expect.poll(() => selectionAspect(page)).toBe('tall');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => selectionAspect(page)).toBe('wide');
});

test('delete existing image and undo', async ({ page }) => {
  await openFixture(page, 'scan.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Select').click();
  await clickAt(page, 0, [250, 190]);
  await page.getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(() => countPixels(page, 0, [150, 120, 200, 140], 'nonwhite')).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => countPixels(page, 0, [150, 120, 200, 140], 'nonwhite')).toBeGreaterThan(1000);
});

test('an inserted JPEG photo is saved as JPEG, not re-encoded pixels', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool(page, 'Insert image').click()]);
  await chooser.setFiles('tests/fixtures/photo.jpg');
  await expect(page.locator('.annot-selection')).toBeVisible();
  await expect.poll(() => countPixels(page, 0, [0, 300, 612, 200], 'red')).toBeGreaterThan(200);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const bytes = readFileSync((await dl.path())!).toString('latin1');
  expect(bytes).toContain('/DCTDecode');
});
