import { test, expect, type Page } from '@playwright/test';

async function openOnPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}

const inView = async (page: Page, name: string) => {
  const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
  return b.x >= 0 && b.x + b.width <= 390 && b.width > 0;
};

test('on a phone the document gets the screen; the side panels start closed', async ({ page }) => {
  await openOnPhone(page);
  const pageBox = (await page.getByTestId('page-0').boundingBox())!;
  expect(pageBox.width).toBeGreaterThan(300);
  expect(pageBox.x).toBeGreaterThanOrEqual(0);
  await expect(page.getByRole('complementary', { name: 'Pages and outline' })).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Properties' })).toBeHidden();
});

test('on a phone Open, Undo, Save and Tools stay on screen', async ({ page }) => {
  await openOnPhone(page);
  for (const name of ['Open', 'Undo', 'Save', 'Document tools']) expect(await inView(page, name), name).toBe(true);
});

test('on a phone every tab can be reached', async ({ page }) => {
  await openOnPhone(page);
  await page.getByRole('tab', { name: 'Redact' }).click();
  await expect(page.getByRole('tab', { name: 'Redact' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await expect(page.getByRole('tab', { name: 'Annotate' })).toHaveAttribute('aria-selected', 'true');
});

test('on a phone the drawer buttons appear only once a document is open', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Show pages' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Show properties' })).toBeHidden();
});

test('on a phone the properties drawer scrolls even after the desktop toggle hid the panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('button', { name: 'Toggle properties panel' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  // The desktop panel toggles aren't offered on phones (the top bar has drawer buttons).
  await expect(page.getByRole('button', { name: 'Toggle properties panel' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeHidden();
  await page.getByRole('button', { name: 'Show properties' }).click();
  const right = page.getByRole('complementary', { name: 'Properties' });
  await expect(right).toBeVisible();
  expect(await right.evaluate((e) => getComputedStyle(e).overflowY)).toBe('auto');
});

test('on a phone the sidebar and properties open over the page from the top bar', async ({ page }) => {
  await openOnPhone(page);
  await page.getByRole('button', { name: 'Show pages' }).click();
  const left = page.getByRole('complementary', { name: 'Pages and outline' });
  await expect(left).toBeVisible();
  // Over the document, not squeezing it.
  expect((await page.getByTestId('page-0').boundingBox())!.width).toBeGreaterThan(300);
  // Picking a page closes it again.
  await left.locator('.thumb[data-page="1"]').click();
  await expect(left).toBeHidden();
  await page.getByRole('button', { name: 'Show properties' }).click();
  await expect(page.getByRole('complementary', { name: 'Properties' })).toBeVisible();
  await page.getByRole('button', { name: 'Show properties' }).click();
  await expect(page.getByRole('complementary', { name: 'Properties' })).toBeHidden();
});

test('wide screens label the tools; narrower ones show icons only', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  const textBox = page.getByRole('toolbar').getByRole('button', { name: 'Text box', exact: true });
  await expect(textBox.getByText('Text box')).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(textBox.getByText('Text box')).toBeHidden();
});

test('hand-built labelled tools (Forms tab) match the other tool labels', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await page.getByRole('tab', { name: 'Forms' }).click();
  const label = page.getByRole('toolbar').getByRole('button', { name: 'Add field' }).locator('.tool-label');
  await expect(label).toBeVisible();
  expect(await label.evaluate((e) => getComputedStyle(e).fontSize)).toBe('11px');
});

test('desktop keeps both panels open and no phone-only buttons', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByRole('complementary', { name: 'Pages and outline' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show pages' })).toBeHidden();
});
