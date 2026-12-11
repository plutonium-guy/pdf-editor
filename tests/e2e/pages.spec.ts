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

async function download(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return { name: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

/** Entry names and first bytes of a stored ZIP (central directory walk). */
function zipEntries(z: Buffer) {
  let eocd = z.length - 22;
  while (z.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const n = z.readUInt16LE(eocd + 10);
  let p = z.readUInt32LE(eocd + 16);
  const out: { name: string; head: string }[] = [];
  for (let i = 0; i < n; i++) {
    const nameLen = z.readUInt16LE(p + 28);
    const local = z.readUInt32LE(p + 42);
    const name = z.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
    out.push({ name, head: z.subarray(start, start + 4).toString('latin1') });
    p += 46 + nameLen + z.readUInt16LE(p + 30) + z.readUInt16LE(p + 32);
  }
  return out;
}

async function addFiles(page: Page, ...names: string[]) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tool(page, 'Add files').click()]);
  await chooser.setFiles(names.map((n) => `tests/fixtures/${n}`));
}

test('merge appends pages', async ({ page }) => {
  await openPages(page);
  await addFiles(page, 'rotated.pdf');
  await expect(cells(page)).toHaveCount(4);
  await expect(cell(page, 4)).toHaveAttribute('aria-selected', 'true');
  expect(await aspect(page, 4)).toBe('landscape');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cells(page)).toHaveCount(3);
});

test('merge several files is one undo step; a corrupt one is skipped', async ({ page }) => {
  await openPages(page);
  await cell(page, 1).click();
  await addFiles(page, 'rotated.pdf', 'corrupt.pdf', 'mixed-sizes.pdf');
  await expect(page.getByText('Couldn’t add “corrupt.pdf” — it isn’t a valid PDF.')).toBeVisible();
  await expect(cells(page)).toHaveCount(7);
  expect(await aspect(page, 2)).toBe('landscape'); // rotated.pdf went right after page 1
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cells(page)).toHaveCount(3);
});

test('merge password-protected file', async ({ page }) => {
  await openPages(page);
  await addFiles(page, 'encrypted.pdf');
  const dlg = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  await expect(cells(page)).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await addFiles(page, 'encrypted.pdf');
  await dlg.getByLabel('Password').fill('secret');
  await dlg.getByRole('button', { name: 'Open' }).click();
  await expect(cells(page)).toHaveCount(6);
});

test('extract downloads selected pages', async ({ page }) => {
  await openPages(page);
  await expect(tool(page, 'Extract')).toBeDisabled();
  await cell(page, 2).click();
  await cell(page, 3).click({ modifiers: ['Shift'] });
  const { name, bytes } = await download(page, () => tool(page, 'Extract').click());
  expect(name).toBe('three-pages (pages 2-3).pdf');
  await expect(cells(page)).toHaveCount(3);
  await page.setInputFiles('input[type=file]', { name, mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText(name);
  await expect(cells(page)).toHaveCount(2);
});

test('split every 1 page downloads a zip of 3 PDFs', async ({ page }) => {
  await openPages(page);
  await tool(page, 'Split').click();
  const dlg = page.getByRole('dialog', { name: 'Split into separate PDFs' });
  await dlg.getByLabel('Pages per file').fill('1');
  const { name, bytes } = await download(page, () => dlg.getByRole('button', { name: 'Split' }).click());
  expect(name).toBe('three-pages (split).zip');
  expect(zipEntries(bytes)).toEqual([
    { name: 'three-pages (page 1).pdf', head: '%PDF' },
    { name: 'three-pages (page 2).pdf', head: '%PDF' },
    { name: 'three-pages (page 3).pdf', head: '%PDF' },
  ]);
  await expect(dlg).toBeHidden();
});

test('split ranges validation message', async ({ page }) => {
  await openPages(page);
  await tool(page, 'Split').click();
  const dlg = page.getByRole('dialog', { name: 'Split into separate PDFs' });
  await dlg.getByLabel('Page ranges').click();
  await dlg.getByLabel('Page ranges').fill('3-1');
  await dlg.getByRole('button', { name: 'Split' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('Range 3-1 is backwards');
  await dlg.getByLabel('Page ranges').fill('1-2, 3');
  const { name, bytes } = await download(page, () => dlg.getByRole('button', { name: 'Split' }).click());
  expect(name).toBe('three-pages (split).zip');
  expect(zipEntries(bytes).map((e) => e.name)).toEqual(['three-pages (pages 1-2).pdf', 'three-pages (page 3).pdf']);
});

test('drop files onto open document offers to add', async ({ page }) => {
  await openPages(page);
  const drop = async () => {
    const dt = await page.evaluateHandle(async () => {
      const d = new DataTransfer();
      for (const n of ['rotated.pdf', 'three-pages.pdf']) {
        const b = await (await fetch(`/tests/fixtures/${n}`)).arrayBuffer();
        d.items.add(new File([b], n, { type: 'application/pdf' }));
      }
      return d;
    });
    await page.dispatchEvent('.canvas-area', 'drop', { dataTransfer: dt });
  };
  await drop();
  const dlg = page.getByRole('dialog', { name: 'Add 2 files to this document?' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Add' }).click();
  await expect(cells(page)).toHaveCount(7);
  await drop();
  await dlg.getByRole('button', { name: 'Open first file' }).click();
  // the merge made the document dirty, so opening another file asks first
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('doc-title')).toHaveText('rotated.pdf');
});

test('undo page delete then undo annotation', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.keyboard.press('r');
  const { drag, countPixels } = await import('./helpers');
  await drag(page, 0, [[100, 200], [300, 300]]);
  await expect.poll(() => countPixels(page, 0, [95, 195, 210, 10], 'red')).toBeGreaterThan(100);
  await page.getByRole('tab', { name: 'Pages' }).click();
  await cell(page, 2).click();
  await tool(page, 'Delete').click();
  await expect(cells(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cells(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('tab', { name: 'View' }).click();
  await expect.poll(() => countPixels(page, 0, [95, 195, 210, 10], 'red')).toBe(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => countPixels(page, 0, [95, 195, 210, 10], 'red')).toBeGreaterThan(100);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByTestId('page-2')).toHaveCount(0);
});

test('grid keeps keyboard focus after a page operation', async ({ page }) => {
  await openPages(page);
  await cell(page, 2).click();
  await page.keyboard.press('Delete');
  await expect(cells(page)).toHaveCount(2);
  await expect(page.locator('[role=option]:focus')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('[role=option][aria-selected=true]')).toHaveCount(2);
});

test('merging a PDF with form fields then saving works', async ({ page }) => {
  await openPages(page);
  await addFiles(page, 'form.pdf');
  await expect(cells(page)).toHaveCount(4);
  const { bytes } = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
  await expect(page.getByText('The PDF engine stopped unexpectedly')).toHaveCount(0);
});
