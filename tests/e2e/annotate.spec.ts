import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, drag, openFixture, undoButton } from './helpers';

async function annotate(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Annotate' }).click();
}
const tool = (page: Page, label: string) => page.getByRole('toolbar').getByRole('button', { name: label, exact: true });

test('annotate tab enabled with its tools', async ({ page }) => {
  await annotate(page);
  for (const label of ['Select', 'Highlight', 'Underline', 'Strikeout', 'Draw', 'Rectangle', 'Ellipse', 'Line', 'Arrow', 'Note', 'Text box', 'Stamp']) {
    await expect(tool(page, label)).toBeVisible();
  }
  await expect(tool(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
});

test('keyboard shortcuts pick tools', async ({ page }) => {
  await annotate(page);
  await page.keyboard.press('r');
  await expect(tool(page, 'Rectangle')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool(page, 'Select')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('h');
  await expect(tool(page, 'Highlight')).toHaveAttribute('aria-pressed', 'true');
});

test('highlight text by dragging', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Highlight').click();
  await drag(page, 0, [[74, 85], [140, 86], [210, 86]]);
  await expect.poll(() => countPixels(page, 0, [72, 72, 140, 28], 'yellow')).toBeGreaterThan(400);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add highlight/);
  await expect(page.locator('.annot-preview')).toHaveCount(0);
});

test('underline and strikeout create annotations', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Underline').click();
  await drag(page, 0, [[74, 85], [210, 86]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add underline/);
  await tool(page, 'Strikeout').click();
  await drag(page, 0, [[74, 85], [210, 86]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add strikeout/);
});

test('draw ink stroke', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Draw').click();
  await drag(page, 0, [[100, 300], [200, 320], [300, 300]]);
  await expect.poll(() => countPixels(page, 0, [195, 312, 10, 16], 'red')).toBeGreaterThan(5);
  await expect(tool(page, 'Draw')).toHaveAttribute('aria-pressed', 'true');
});

test('draws rectangle', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 200], [300, 300]]);
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'red')).toBeGreaterThan(10);
  expect(await countPixels(page, 0, [150, 220, 100, 60], 'nonwhite')).toBe(0);
});

test('draws rectangle on rotated page', async ({ page }) => {
  await annotate(page, 'rotated.pdf');
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 100], [220, 160]], { size: [792, 612] });
  await expect.poll(() => countPixels(page, 0, [97, 120, 6, 20], 'red', 792)).toBeGreaterThan(10);
});

test('draws rectangle after rotating the view', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('button', { name: 'Rotate right' }).click();
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 200], [300, 300]], { rotation: 90 });
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'red')).toBeGreaterThan(10);
});

test('ellipse line arrow', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Ellipse').click();
  await drag(page, 0, [[100, 130], [300, 230]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add ellipse/);
  await tool(page, 'Line').click();
  await drag(page, 0, [[100, 260], [300, 260]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add line/);
  await tool(page, 'Arrow').click();
  await drag(page, 0, [[100, 300], [300, 300]]);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add arrow/);
  await expect.poll(() => countPixels(page, 0, [150, 255, 100, 10], 'red')).toBeGreaterThan(50);
  await expect.poll(() => countPixels(page, 0, [291, 293, 6, 5], 'red')).toBeGreaterThan(3);
});

test('shift constrains rectangle to a square', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 200], [300, 260]], { shift: true });
  // square of side 200: right edge at x = 300 reaches down to y = 400
  await expect.poll(() => countPixels(page, 0, [297, 380, 6, 10], 'red')).toBeGreaterThan(5);
});

test('tiny drag creates nothing', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 300], [101, 301]]);
  await page.waitForTimeout(300);
  await expect(undoButton(page)).toBeDisabled();
  expect(await countPixels(page, 0, [95, 295, 12, 12], "nonwhite")).toBe(0);
});

test('text box commit with ⌘Enter', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Text box').click();
  await clickAt(page, 0, [100, 400]);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await expect(box).toBeFocused();
  await box.fill('Hello box');
  await box.press('ControlOrMeta+Enter');
  await expect(box).toBeHidden();
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add text box/);
  await expect.poll(() => countPixels(page, 0, [100, 400, 100, 20], 'dark')).toBeGreaterThan(20);
  await expect(tool(page, 'Select')).toHaveAttribute('aria-pressed', 'true');
});

test('empty text box creates nothing', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Text box').click();
  await clickAt(page, 0, [100, 400]);
  await page.getByRole('textbox', { name: 'Text box' }).press('Escape');
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeHidden();
  await expect(undoButton(page)).toBeDisabled();
});

test('stamp approved', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Stamp').click();
  await page.getByRole('menuitem', { name: 'Approved' }).click();
  await clickAt(page, 0, [300, 500]);
  await expect.poll(() => countPixels(page, 0, [225, 478, 150, 44], 'nonwhite')).toBeGreaterThan(300);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo add stamp/);
});

test('escape cancels drag', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Rectangle').click();
  const [a, b] = [await import('./helpers').then((h) => h.toClient(page, 0, [100, 100])), await import('./helpers').then((h) => h.toClient(page, 0, [300, 300]))];
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await expect(page.locator('.annot-preview')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.annot-preview')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(undoButton(page)).toBeDisabled();
});

test('color and width pickers apply to new shapes', async ({ page }) => {
  await annotate(page);
  await tool(page, 'Rectangle').click();
  await page.getByRole('button', { name: 'Blue' }).click();
  await page.getByLabel('Stroke width').selectOption('8');
  await drag(page, 0, [[100, 200], [300, 300]]);
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'blue')).toBeGreaterThan(30);
});
