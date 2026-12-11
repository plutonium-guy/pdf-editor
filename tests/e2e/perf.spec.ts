import { test, expect } from '@playwright/test';

test('500-page file shows first page under 1s after engine ready', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.engine-status')).toBeHidden(); // engine loaded
  const t0 = Date.now();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/big.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 5000 });
  const ms = Date.now() - t0;
  console.log(`first page in ${ms} ms`);
  expect(ms).toBeLessThan(1000);
});
