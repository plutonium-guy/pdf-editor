import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search document' });
const count = (page: Page) => page.getByTestId('search-count');

async function openReplace(page: Page, query: string) {
  await openFixture(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill(query);
  await expect(count(page)).toHaveText('1 of 3');
  await page.getByRole('button', { name: 'Find and replace' }).click();
  await expect(page.getByRole('textbox', { name: 'Replace with' })).toBeVisible();
}

async function expectCount(page: Page, q: string, want: string) {
  await searchBox(page).fill(q);
  await expect(count(page)).toHaveText(want);
}

test('replace current match', async ({ page }) => {
  await openReplace(page, 'alpha');
  await page.getByRole('textbox', { name: 'Replace with' }).fill('omega');
  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(count(page)).toHaveText('1 of 2');
  await expectCount(page, 'omega', '1 of 1');
  await expect(page.locator('.results-list .r-page').first()).toHaveText('Page 1');
});

test('replace all is one undo step', async ({ page }) => {
  await openReplace(page, 'alpha');
  await page.getByRole('textbox', { name: 'Replace with' }).fill('omega');
  await page.getByRole('button', { name: 'Replace all' }).click();
  await expect(page.getByTestId('toast')).toHaveText('Replaced 3 matches.');
  await expect(count(page)).toHaveText('No results');
  await expectCount(page, 'omega', '1 of 3');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectCount(page, 'alpha', '1 of 3');
  await expectCount(page, 'omega', 'No results');
});
