import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

const cells = (page: Page) => page.getByRole('listbox', { name: 'Pages' }).getByRole('option');
const cell = (page: Page, n: number) => page.getByRole('option', { name: `Page ${n}`, exact: true });
const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });

async function openPages(page: Page, name = 'three-pages.pdf', count = 3) {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Pages' }).click();
  await expect(cells(page)).toHaveCount(count);
}

/** Canvas aspect of a grid cell's thumbnail: 'landscape' | 'portrait' once rendered. */
async function aspect(page: Page, n: number) {
  const c = cell(page, n).locator('canvas');
  await expect(c).toHaveAttribute('data-rendered', 'true');
  return c.evaluate((el: HTMLCanvasElement) => (el.width > el.height ? 'landscape' : 'portrait'));
}

async function searchPageOf(page: Page, text: string) {
  await page.getByRole('tab', { name: 'View' }).click();
  await expect(page.getByTestId('page-0')).toBeVisible({ timeout: 5000 });
  await page.getByRole('toolbar').getByRole('button', { name: 'Search' }).click();
  await page.getByRole('searchbox', { name: 'Search document' }).fill(text);
  await expect(page.getByTestId('search-count')).toHaveText('1 of 1');
  return page.locator('.results-list .r-page').first().textContent();
}

test('pages tab shows grid of all pages', async ({ page }) => {
  await openPages(page);
  await expect(page.getByTestId('page-0')).toBeHidden();
  for (const n of [1, 2, 3]) expect(await aspect(page, n)).toBe('portrait');
  await expect(tool(page, 'Delete')).toBeDisabled();
  await page.getByRole('tab', { name: 'View' }).click();
  await expect(page.getByTestId('page-0')).toBeVisible();
});

test('rotate selected pages', async ({ page }) => {
  await openPages(page);
  await cell(page, 1).click();
  await expect(cell(page, 1)).toHaveAttribute('aria-selected', 'true');
  await tool(page, 'Rotate right').click();
  await expect.poll(() => aspect(page, 1)).toBe('landscape');
  expect(await aspect(page, 2)).toBe('portrait');
  await expect(cell(page, 1)).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'View' }).click();
  const c = page.getByTestId('page-0');
  await expect(c).toHaveAttribute('data-rendered', 'true');
  expect(await c.evaluate((el: HTMLCanvasElement) => el.width > el.height)).toBe(true);
});

test('delete pages and undo', async ({ page }) => {
  await openPages(page);
  await cell(page, 2).click();
  await cell(page, 3).click({ modifiers: ['Shift'] });
  await tool(page, 'Delete').click();
  await expect(cells(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cells(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(cells(page)).toHaveCount(1);
});

test('delete all pages is refused', async ({ page }) => {
  await openPages(page);
  await cell(page, 1).click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('[role=option][aria-selected=true]')).toHaveCount(3);
  await page.keyboard.press('Delete');
  await expect(page.getByText('A PDF needs at least one page')).toBeVisible();
  await expect(cells(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('insert blank page', async ({ page }) => {
  await openPages(page);
  await cell(page, 1).click();
  await tool(page, 'Insert blank page').click();
  await expect(cells(page)).toHaveCount(4);
  await expect(cell(page, 2)).toHaveAttribute('aria-selected', 'true');
  const c = cell(page, 2).locator('canvas');
  await expect(c).toHaveAttribute('data-rendered', 'true');
  const blank = await c.evaluate((el: HTMLCanvasElement) => {
    const d = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data;
    return d.every((v, i) => i % 4 === 3 || v > 250);
  });
  expect(blank).toBe(true);
  expect(await searchPageOf(page, 'Page 2 alpha')).toBe('Page 3');
});

test('drag to reorder', async ({ page }) => {
  await openPages(page);
  const from = (await cell(page, 3).boundingBox())!;
  const to = (await cell(page, 1).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 6, to.y + to.height / 2, { steps: 8 });
  await expect(page.locator('.drop-indicator')).toBeVisible();
  await page.mouse.up();
  await expect(cell(page, 1)).toHaveAttribute('aria-selected', 'true');
  expect(await searchPageOf(page, 'Page 3 alpha')).toBe('Page 1');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  // the reload after undo closes the (now stale) search
  await expect(page.getByRole('searchbox', { name: 'Search document' })).toBeHidden();
  expect(await searchPageOf(page, 'Page 1 alpha')).toBe('Page 1');
});

test('keyboard select all and rotate', async ({ page }) => {
  await openPages(page);
  await cell(page, 1).focus();
  await page.keyboard.press('ArrowRight');
  await expect(cell(page, 2)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(cell(page, 2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ControlOrMeta+a');
  await tool(page, 'Rotate left').click();
  for (const n of [1, 2, 3]) await expect.poll(() => aspect(page, n)).toBe('landscape');
});
