import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, drag, openFixture, redoButton, undoButton } from './helpers';

const tool = (page: Page, label: string) => page.getByRole('toolbar').getByRole('button', { name: label, exact: true });
const props = (page: Page) => page.getByRole('complementary', { name: 'Properties' });
const leftEdge = (page: Page) => countPixels(page, 0, [97, 240, 6, 20], 'red');

async function rect(page: Page, from: [number, number] = [100, 200], to: [number, number] = [300, 300]) {
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [from, to]);
  // wait until the annotation exists (its first render shows the left edge)
  await expect.poll(() => countPixels(page, 0, [from[0] - 3, (from[1] + to[1]) / 2 - 10, 6, 20], 'red')).toBeGreaterThan(10);
}

async function start(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Annotate' }).click();
}

test('undo and redo a rectangle', async ({ page }) => {
  await start(page);
  await rect(page);
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => leftEdge(page)).toBe(0);
  await expect(redoButton(page)).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
  await undoButton(page).click();
  await expect.poll(() => leftEdge(page)).toBe(0);
  await redoButton(page).click();
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
});

test('undo delete of foreign annotation restores it', async ({ page }) => {
  await start(page, 'annotated.pdf');
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect.poll(() => countPixels(page, 0, [97, 235, 6, 20], 'red')).toBe(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => countPixels(page, 0, [97, 235, 6, 20], 'red')).toBeGreaterThan(5);
});

test('undo move', async ({ page }) => {
  await start(page);
  await rect(page);
  await page.keyboard.press('v');
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await drag(page, 0, [[200, 250], [250, 330]]);
  await expect.poll(() => leftEdge(page)).toBe(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
});

test('undo restyle', async ({ page }) => {
  await start(page);
  await rect(page);
  await page.keyboard.press('v');
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByRole('button', { name: 'Blue' }).click();
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'blue')).toBeGreaterThan(10);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
});

test('undo after save keeps working', async ({ page }) => {
  await start(page);
  await rect(page);
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  await rect(page, [100, 400], [300, 450]);
  await expect.poll(() => countPixels(page, 0, [97, 415, 6, 20], 'red')).toBeGreaterThan(10);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => countPixels(page, 0, [97, 415, 6, 20], 'red')).toBe(0);
  expect(await leftEdge(page)).toBeGreaterThan(10);
});

test('deleted foreign annotation purged by save drops its undo entry', async ({ page }) => {
  await start(page, 'annotated.pdf');
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(undoButton(page)).toBeEnabled();
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  await expect(undoButton(page)).toBeDisabled();
  await expect(page.locator('.app')).toHaveAttribute('data-dirty', 'false');
});

test('open another file with unsaved edits asks first', async ({ page }) => {
  await start(page);
  await rect(page);
  await expect(undoButton(page)).toBeEnabled();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/rotated.pdf');
  const dlg = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('three-pages.pdf');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('doc-title')).toHaveText('three-pages.pdf');
  await expect.poll(() => leftEdge(page)).toBeGreaterThan(10);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/rotated.pdf');
  await dlg.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
  await expect(undoButton(page)).toBeDisabled();
});

test('no prompt after saving', async ({ page }) => {
  await start(page);
  await rect(page);
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/rotated.pdf');
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
});

test('dirty marker in title', async ({ page }) => {
  await start(page);
  await expect(page).toHaveTitle('three-pages.pdf — PDF Editor');
  await rect(page);
  await expect(page).toHaveTitle('• three-pages.pdf — PDF Editor');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page).toHaveTitle('three-pages.pdf — PDF Editor');
});

test('beforeunload is armed when dirty', async ({ page }) => {
  await start(page);
  const armed = () => page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(await armed()).toBe(false);
  await rect(page);
  await expect(page.locator('.app')).toHaveAttribute('data-dirty', 'true');
  expect(await armed()).toBe(true);
});
