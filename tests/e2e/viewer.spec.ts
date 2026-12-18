import { test, expect, type Page } from '@playwright/test';

async function open(page: Page, name: string) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', `tests/fixtures/${name}`);
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}

const slot = (page: Page, i: number) => page.locator(`.page-slot[data-page="${i}"]`);
const box = async (page: Page, i: number) => (await slot(page, i).boundingBox())!;

test('continuous scroll renders lazily', async ({ page }) => {
  await open(page, 'big.pdf');
  await expect(page.getByTestId('page-400')).not.toHaveAttribute('data-rendered', 'true');
  await slot(page, 400).scrollIntoViewIfNeeded();
  await expect(page.getByTestId('page-400')).toHaveAttribute('data-rendered', 'true');
});

test('fit width / fit page / zoom', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  const area = (await page.locator('.viewer').boundingBox())!;
  await page.getByRole('button', { name: 'Fit width' }).click();
  await expect.poll(async () => (await box(page, 0)).width).toBeGreaterThan(area.width - 70);
  expect((await box(page, 0)).width).toBeLessThanOrEqual(area.width);

  await page.getByRole('button', { name: 'Fit page' }).click();
  await expect.poll(async () => (await box(page, 0)).height).toBeLessThanOrEqual(area.height);
  expect((await box(page, 0)).height).toBeGreaterThan(area.height - 70);

  const zoom = page.getByRole('textbox', { name: 'Zoom' });
  await zoom.fill('100');
  await zoom.press('Enter');
  await expect.poll(async () => Math.round((await box(page, 0)).width)).toBe(816); // 612pt × 96/72
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(zoom).not.toHaveValue('100%');
  await expect.poll(async () => (await box(page, 0)).width).toBeGreaterThan(816);
});

test('zoom keyboard shortcuts', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  const zoom = page.getByRole('textbox', { name: 'Zoom' });
  await zoom.fill('100');
  await zoom.press('Enter');
  await page.locator('.viewer').click();
  await page.keyboard.press('ControlOrMeta+=');
  await expect(zoom).toHaveValue('125%');
  await page.keyboard.press('ControlOrMeta+-');
  await expect(zoom).toHaveValue('100%');
});

test('mixed page sizes', async ({ page }) => {
  await open(page, 'mixed-sizes.pdf');
  const b0 = await box(page, 0);
  const b1 = await box(page, 1);
  const b2 = await box(page, 2);
  expect(b1.width / b1.height).toBeCloseTo(1190.55 / 841.89, 1);
  expect(b2.width / b2.height).toBeCloseTo(200 / 600, 1);
  expect(b0.width / b0.height).toBeCloseTo(612 / 792, 1);
  await expect(page.getByTestId('page-2')).toHaveAttribute('data-rendered', 'true');
});

test('rotated page renders upright', async ({ page }) => {
  await open(page, 'rotated.pdf');
  const b = await box(page, 0);
  expect(b.width).toBeGreaterThan(b.height);
});

test('thumbnail click jumps', async ({ page }) => {
  await open(page, 'big.pdf');
  await page.getByRole('button', { name: 'Page 3', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('3');
  await expect(page.getByRole('button', { name: 'Page 3', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('thumbnails render', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await expect(page.locator('.thumb canvas[data-rendered=true]')).toHaveCount(3);
});

test('page indicator input jumps', async ({ page }) => {
  await open(page, 'big.pdf');
  const input = page.getByRole('textbox', { name: 'Page number' });
  await input.fill('250');
  await input.press('Enter');
  await expect(page.getByTestId('page-249')).toHaveAttribute('data-rendered', 'true');
  await expect(slot(page, 249)).toBeInViewport();
  await expect(input).toHaveValue('250');
});

test('rotate view', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  const before = await box(page, 0);
  await page.getByRole('button', { name: 'Rotate right' }).click();
  await expect.poll(async () => (await box(page, 0)).width).toBeGreaterThan((await box(page, 0)).height);
  const after = await box(page, 0);
  expect(after.width / after.height).toBeCloseTo(before.height / before.width, 1);
});

test('two-up layout puts pages side by side', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.getByRole('button', { name: 'Two pages' }).click();
  await expect.poll(async () => Math.abs((await box(page, 0)).y - (await box(page, 1)).y)).toBeLessThan(2);
  expect((await box(page, 1)).x).toBeGreaterThan((await box(page, 0)).x);
});

test('single page layout shows one page and arrow keys move', async ({ page }) => {
  await open(page, 'three-pages.pdf');
  await page.getByRole('button', { name: 'Single page' }).click();
  await expect(slot(page, 1)).toBeHidden();
  await page.locator('.viewer').click();
  await page.keyboard.press('ArrowRight');
  await expect(slot(page, 1)).toBeVisible();
  await expect(slot(page, 0)).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Page number' })).toHaveValue('2');
});

test('bounded bitmaps', async ({ page }) => {
  await open(page, 'big.pdf');
  for (const i of [50, 150, 300, 450, 499]) {
    await slot(page, i).scrollIntoViewIfNeeded();
    await expect(page.getByTestId(`page-${i}`)).toHaveAttribute('data-rendered', 'true');
  }
  expect(await page.locator('.page-slot canvas[data-rendered=true]').count()).toBeLessThanOrEqual(6);
});

test('pages render while a long scroll is still going, not only after it stops', async ({ page }) => {
  await open(page, 'big.pdf');
  const rendersDuringScroll = await page.evaluate(async () => {
    const v = document.querySelector('.viewer')!;
    let renders = 0;
    const mo = new MutationObserver((ms) => {
      for (const m of ms) if ((m.target as HTMLElement).dataset.rendered === 'true') renders++;
    });
    mo.observe(v, { subtree: true, attributes: true, attributeFilter: ['data-rendered'] });
    // A steady fling: 400 px every 40 ms for 1.6 s.
    for (let i = 0; i < 40; i++) {
      v.scrollTop += 400;
      await new Promise((r) => setTimeout(r, 40));
    }
    mo.disconnect();
    return renders;
  });
  expect(rendersDuringScroll).toBeGreaterThan(3);
});

test('after scrolling down, the next two pages below the view are ready', async ({ page }) => {
  await open(page, 'big.pdf');
  await page.locator('.viewer').evaluate((v) => (v.scrollTop = 20 * (v.querySelector('.page-slot') as HTMLElement).offsetHeight));
  await page.waitForTimeout(150);
  await page.locator('.viewer').evaluate((v) => (v.scrollTop += 300));
  const last = await page.locator('.viewer').evaluate((v) => {
    const bottom = v.scrollTop + v.clientHeight;
    const slots = [...v.querySelectorAll<HTMLElement>('.page-slot')];
    return slots.filter((s) => s.offsetTop < bottom).length - 1;
  });
  await expect(page.getByTestId(`page-${last + 2}`)).toHaveAttribute('data-rendered', 'true');
});
