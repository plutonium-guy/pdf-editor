import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, drag, openFixture, toClient, undoButton } from './helpers';

const tool = (page: Page, label: string) => page.getByRole('toolbar').getByRole('button', { name: label, exact: true });

async function rect(page: Page) {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 200], [300, 300]]);
  await expect(undoButton(page)).toHaveAttribute('title', /add rectangle/);
}

async function textBox(page: Page, at: [number, number], text: string) {
  await tool(page, 'Text box').click();
  await clickAt(page, 0, at);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await box.fill(text);
  await box.press('ControlOrMeta+Enter');
  await expect(undoButton(page)).toHaveAttribute('title', /add text box/);
}

async function hover(page: Page, p: [number, number]) {
  const c = await toClient(page, 0, p);
  await page.mouse.move(c[0], c[1], { steps: 3 });
}

test('hovering an edit shows a bin that deletes it, with any tool', async ({ page }) => {
  await rect(page);
  await tool(page, 'Draw').click();
  await hover(page, [200, 250]);
  const bin = page.getByRole('button', { name: 'Delete rectangle' });
  await expect(bin).toBeVisible();
  await bin.click();
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'red')).toBe(0);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo delete rectangle/);
  await undoButton(page).click();
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'red')).toBeGreaterThan(10);
});

test('the bin disappears when the pointer leaves the edit', async ({ page }) => {
  await rect(page);
  await hover(page, [200, 250]);
  await expect(page.getByRole('button', { name: 'Delete rectangle' })).toBeVisible();
  await hover(page, [450, 600]);
  await expect(page.getByRole('button', { name: 'Delete rectangle' })).toBeHidden();
});

test('a selected edit has a bin too (touch has no hover)', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.locator('.annot-selection').getByRole('button', { name: 'Delete rectangle' }).click();
  await expect(page.locator('.annot-selection')).toHaveCount(0);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo delete rectangle/);
});

test('a text box can be dragged while the Text box tool is still active', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await textBox(page, [100, 200], 'Move me');
  await tool(page, 'Text box').click();
  await drag(page, 0, [[115, 207], [215, 407]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo move text box/);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toHaveCount(0);
});

test('a quick click-drag moves once and the box does not follow the mouse afterwards', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  const [a, b] = [await toClient(page, 0, [200, 250]), await toClient(page, 0, [260, 310])];
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move(b[0], b[1]);
  await page.mouse.up();
  await expect(undoButton(page)).toHaveAttribute('title', /Undo move rectangle/);
  const before = await page.locator('.annot-selection').boundingBox();
  const c = await toClient(page, 0, [450, 650]);
  await page.mouse.move(c[0], c[1], { steps: 5 });
  expect(await page.locator('.annot-selection').boundingBox()).toEqual(before);
});

test('hovering an edit in Select mode shows the move cursor', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  await hover(page, [200, 250]);
  await expect(page.locator('.viewer')).toHaveAttribute('data-hover-move', 'true');
});

test('the bin does not cover the top-right resize handle', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  await clickAt(page, 0, [200, 250]);
  const h = await page.locator('.handle[data-handle=ne]').boundingBox();
  const hit = await page.evaluate(([x, y]) => (document.elementFromPoint(x, y) as HTMLElement).dataset.handle ?? null, [h!.x + h!.width / 2, h!.y + h!.height / 2]);
  expect(hit).toBe('ne');
});

test('the Text box tool still makes a new box on top of a shape', async ({ page }) => {
  await rect(page);
  await tool(page, 'Text box').click();
  await clickAt(page, 0, [200, 250]);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeVisible();
});

test('a cancelled press (e.g. touch scroll) leaves no drag behind', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  const a = await toClient(page, 0, [200, 250]);
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.evaluate(() => document.querySelector('.viewer')!.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
  const b = await toClient(page, 0, [300, 400]);
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
  await expect(undoButton(page)).toHaveAttribute('title', /add rectangle/);
});

test('a selected edit can be dragged by touch (no page scroll grabs it)', async ({ page }) => {
  await rect(page);
  await page.keyboard.press('v');
  await clickAt(page, 0, [200, 250]);
  const css = await page.locator('.annot-selection').evaluate((el) => [getComputedStyle(el).touchAction, getComputedStyle(el).pointerEvents]);
  expect(css).toEqual(['none', 'auto']);
});
