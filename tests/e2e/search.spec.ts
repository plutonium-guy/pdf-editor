import { test, expect, type Page } from '@playwright/test';

async function open(page: Page, name: string) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', `tests/fixtures/${name}`);
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}

const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search document' });

test('⌘F opens search and highlights hits', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(searchBox(page)).toBeFocused();
  await searchBox(page).fill('alpha');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 3');
  await expect(page.locator('.search-hit')).toHaveCount(3);
  await expect(page.locator('.search-hit.current')).toHaveCount(1);
});

test('toolbar Search button opens search', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(searchBox(page)).toBeFocused();
});

test('enter / shift+enter cycles hits', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill('alpha');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 3');
  await searchBox(page).press('Enter');
  await expect(page.getByTestId('search-count')).toHaveText('2 of 3');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('2');
  await searchBox(page).press('Shift+Enter');
  await searchBox(page).press('Shift+Enter');
  await expect(page.getByTestId('search-count')).toHaveText('3 of 3');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('3');
});

test('case toggle', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill('ALPHA');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 3');
  await page.getByRole('button', { name: 'Match case' }).click();
  await expect(page.getByTestId('search-count')).toHaveText('No results');
  await expect(page.locator('.search-hit')).toHaveCount(0);
});

test('escape closes search and clears highlights', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill('alpha');
  await expect(page.locator('.search-hit')).toHaveCount(3);
  await searchBox(page).press('Escape');
  await expect(searchBox(page)).toBeHidden();
  await expect(page.locator('.search-hit')).toHaveCount(0);
});

test('results tab lists hits with page numbers', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill('alpha');
  await expect(page.getByTestId('search-count')).toHaveText('1 of 3');
  await page.getByRole('tab', { name: 'Results' }).click();
  const items = page.locator('.results-list button');
  await expect(items).toHaveText([/Page 1/, /Page 2/, /Page 3/]);
  await items.nth(2).click();
  await expect(page.getByTestId('search-count')).toHaveText('3 of 3');
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('3');
});

test('outline tab navigates', async ({ page }) => {
  await open(page, 'outline.pdf');
  await page.getByRole('tab', { name: 'Outline' }).click();
  await page.getByRole('button', { name: 'Detail' }).click();
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('3');
});

test('outline tab hidden when no outline', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await expect(page.getByRole('tab', { name: 'Thumbnails' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Outline' })).toBeHidden();
});

test('one-character query waits for Enter', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill('a');
  await page.waitForTimeout(400);
  await expect(page.locator('.search-hit')).toHaveCount(0);
  await searchBox(page).press('Enter');
  await expect(page.getByTestId('search-count')).toContainText('of');
});
