import { test, expect, type Page } from '@playwright/test';
import { clickAt, countPixels, drag, openFixture, toClient, undoButton } from './helpers';

const tool = (page: Page, label: string) => page.getByRole('toolbar').getByRole('button', { name: label, exact: true });
const props = (page: Page) => page.getByRole('complementary', { name: 'Properties' });

async function withRect(page: Page) {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Rectangle').click();
  await drag(page, 0, [[100, 200], [300, 300]]);
  await expect(undoButton(page)).toHaveAttribute('title', /add rectangle/);
  await page.keyboard.press('v');
}

test('click selects annotation and shows properties', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await expect(props(page).getByRole('heading', { name: 'Rectangle' })).toBeVisible();
  await expect(props(page).getByRole('button', { name: 'Blue' })).toBeVisible();
  await expect(page.locator('.annot-selection .handle')).toHaveCount(8);
});

test('click on empty space clears selection', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await clickAt(page, 0, [450, 500]);
  await expect(page.locator('.annot-selection')).toHaveCount(0);
});

test('drag moves annotation', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await drag(page, 0, [[200, 250], [250, 300]]);
  await expect.poll(() => countPixels(page, 0, [147, 320, 6, 20], 'red')).toBeGreaterThan(10);
  expect(await countPixels(page, 0, [97, 240, 6, 20], 'red')).toBe(0);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo move rectangle/);
});

test('resize with corner handle', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  const h = page.locator('.annot-selection .handle[data-handle=se]');
  const box = (await h.boundingBox())!;
  const target = await toClient(page, 0, [400, 350]);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(target[0], target[1], { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => countPixels(page, 0, [397, 300, 6, 20], 'red')).toBeGreaterThan(10);
});

test('delete key removes', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(page.locator('.annot-selection')).toHaveCount(0);
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'red')).toBe(0);
  await expect(undoButton(page)).toHaveAttribute('title', /Undo delete rectangle/);
});

test('arrow keys nudge', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => countPixels(page, 0, [117, 240, 6, 20], 'red')).toBeGreaterThan(10);
});

test('change color updates rendering', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByRole('button', { name: 'Blue' }).click();
  await expect.poll(() => countPixels(page, 0, [97, 240, 6, 20], 'blue')).toBeGreaterThan(10);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByLabel('Fill').check();
  await expect.poll(() => countPixels(page, 0, [150, 220, 100, 60], 'blue')).toBeGreaterThan(1000);
});

test('foreign annotation can move and delete but not restyle', async ({ page }) => {
  await openFixture(page, 'annotated.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await expect(props(page).getByRole('heading', { name: 'Rectangle' })).toBeVisible();
  await expect(props(page).getByRole('button', { name: 'Blue' })).toHaveCount(0);
  await expect(props(page).getByLabel('Comment')).toHaveValue('Check this');
  await expect(props(page).getByText('Alice')).toBeVisible();
  await drag(page, 0, [[200, 240], [200, 340]]);
  await expect.poll(() => countPixels(page, 0, [97, 335, 6, 20], 'red')).toBeGreaterThan(5);
  await page.keyboard.press('Backspace');
  await expect.poll(() => countPixels(page, 0, [97, 335, 6, 20], 'red')).toBe(0);
});

test('editing a comment is undoable', async ({ page }) => {
  await openFixture(page, 'annotated.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByLabel('Comment').fill('Done');
  await props(page).getByLabel('Comment').blur();
  await expect(undoButton(page)).toHaveAttribute('title', /Undo edit comment/);
  await page.keyboard.press('Escape');
  await expect(props(page).getByRole('button', { name: /Done/ })).toBeVisible();
});

test('comments list navigates', async ({ page }) => {
  await openFixture(page, 'annotated.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  const list = props(page).getByRole('list', { name: 'Comments' });
  await expect(list.getByText('Page 1')).toBeVisible();
  await expect(list.getByRole('button')).toHaveCount(2);
  await list.getByRole('button', { name: /Check this/ }).click();
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await expect(props(page).getByLabel('Comment')).toHaveValue('Check this');
});

test('escape clears selection', async ({ page }) => {
  await withRect(page);
  await clickAt(page, 0, [200, 250]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.annot-selection')).toHaveCount(0);
});

test('sticky note opens comment field', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Note').click();
  await clickAt(page, 0, [500, 300]);
  const comment = props(page).getByLabel('Comment');
  await expect(comment).toBeFocused();
  await comment.fill('Remember this');
  await comment.press('Tab');
  await page.keyboard.press('Escape');
  await expect(props(page).getByRole('button', { name: /Remember this/ })).toBeVisible();
});

test('markup is selectable but has no handles', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Highlight').click();
  await drag(page, 0, [[74, 85], [210, 86]]);
  await expect(undoButton(page)).toHaveAttribute('title', /add highlight/);
  await page.keyboard.press('v');
  await clickAt(page, 0, [120, 86]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await expect(page.locator('.annot-selection .handle')).toHaveCount(0);
});

test('save includes a comment still being typed', async ({ page }) => {
  await openFixture(page, 'annotated.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByLabel('Comment').fill('Typed not blurred');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('ControlOrMeta+s')]);
  const bytes = (await import('node:fs')).readFileSync(await download.path());
  await page.goto('/');
  await page.setInputFiles('input[type=file]', { name: 'c.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await expect(props(page).getByRole('button', { name: /Typed not blurred/ })).toBeVisible();
});

test('closing the tab while a comment is being typed asks first', async ({ page }) => {
  await openFixture(page, 'annotated.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await clickAt(page, 0, [200, 240]);
  await expect(page.locator('.annot-selection')).toHaveCount(1);
  await props(page).getByLabel('Comment').fill('Unsaved words');
  const armed = await page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(armed).toBe(true);
});
