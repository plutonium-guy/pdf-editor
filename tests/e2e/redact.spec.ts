import { test, expect, type Page } from '@playwright/test';
import { drag, openFixture } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });
const marks = (page: Page) => page.locator('.redact-mark');
const review = (page: Page) => page.getByRole('region', { name: 'Redaction marks' });
const searchBox = (page: Page) => page.getByRole('searchbox', { name: 'Search document' });

async function openRedact(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Redact' }).click();
}

async function markAllMatches(page: Page, query: string) {
  await tool(page, 'Mark search matches').click();
  await expect(searchBox(page)).toBeVisible();
  await searchBox(page).fill(query);
  await expect(page.getByTestId('search-count')).not.toHaveText('');
  await tool(page, 'Mark search matches').click();
}

test('mark area', async ({ page }) => {
  await openRedact(page);
  await expect(tool(page, 'Apply redactions')).toBeDisabled();
  await drag(page, 0, [[100, 300], [300, 350]]);
  await expect(marks(page)).toHaveCount(1);
  await expect(review(page).getByRole('button', { name: 'Area', exact: true })).toBeVisible();
  await expect(tool(page, 'Apply redactions')).toBeEnabled();
  await expect(tool(page, 'Apply redactions')).toContainText('(1)');
  await drag(page, 0, [[400, 400], [401, 401]]); // too small: ignored
  await expect(marks(page)).toHaveCount(1);
  // marks stay visible in other tabs
  await page.getByRole('tab', { name: 'View' }).click();
  await expect(marks(page)).toHaveCount(1);
});

test('mark text across lines on rotated page', async ({ page }) => {
  await openRedact(page, 'rotated-lines.pdf');
  await page.keyboard.press('x');
  await expect(tool(page, 'Mark text')).toHaveAttribute('aria-pressed', 'true');
  // /Rotate 90: display (x, y) = (pdf y, pdf x); lines at pdf y 700 and 670, x 72…240
  await drag(page, 0, [[708, 76], [677, 225]], { size: [792, 612] });
  await expect(review(page).getByRole('button', { name: 'Text · 2 lines' })).toBeVisible();
  await expect(marks(page)).toHaveCount(2);
});

test('mark all search matches', async ({ page }) => {
  await openRedact(page);
  await markAllMatches(page, 'alpha');
  await expect(marks(page)).toHaveCount(3);
  for (const n of [1, 2, 3]) await expect(review(page).getByText(`Page ${n}`, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(marks(page)).toHaveCount(0); // one undo step for all matches
});

test('mark all matches warns when truncated', async ({ page }) => {
  await openRedact(page, 'many-hits.pdf');
  await markAllMatches(page, 'zebra');
  await expect(page.getByText('Only the first 1000 matches were marked.')).toBeVisible();
  await expect(tool(page, 'Apply redactions')).toContainText('(1000)');
});

test('remove mark from review list', async ({ page }) => {
  await openRedact(page);
  await drag(page, 0, [[100, 300], [300, 350]]);
  await expect(marks(page)).toHaveCount(1);
  await review(page).getByRole('button', { name: 'Remove area mark on page 1' }).click();
  await expect(marks(page)).toHaveCount(0);
  await expect(tool(page, 'Apply redactions')).toBeDisabled();
});

test('undo mark', async ({ page }) => {
  await openRedact(page);
  await drag(page, 0, [[100, 300], [300, 350]]);
  await expect(marks(page)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(marks(page)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(marks(page)).toHaveCount(1);
});
