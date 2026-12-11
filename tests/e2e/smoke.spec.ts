import { test, expect } from '@playwright/test';

test('worker loads both wasm modules and opens a pdf', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('opens a 500-page pdf without running out of memory', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/big.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('500');
});

test('renders first page', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  const canvas = page.getByTestId('page-0');
  await expect(canvas).toBeVisible();
  expect(await canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBe(612);
});
