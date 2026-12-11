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

const applyDialog = (page: Page) => page.getByRole('dialog', { name: /^Apply \d+ redactions? on \d+ pages?\?$/ });

async function expectCount(page: Page, q: string, want: string) {
  if (!(await searchBox(page).isVisible())) await page.keyboard.press('ControlOrMeta+f');
  await searchBox(page).fill(q);
  await expect(page.getByTestId('search-count')).toHaveText(want);
}

async function download(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

test('apply removes text and survives save', async ({ page }) => {
  await openRedact(page);
  await markAllMatches(page, 'SECRET-TOKEN-42');
  await expect(marks(page)).toHaveCount(1);
  await tool(page, 'Apply redactions').click();
  const dlg = applyDialog(page);
  await expect(dlg).toHaveAccessibleName('Apply 1 redaction on 1 page?');
  await expect(dlg).toContainText('cannot be undone once saved');
  await dlg.getByRole('button', { name: 'Apply redactions' }).click();
  await expect(marks(page)).toHaveCount(0);
  await expect(tool(page, 'Apply redactions')).toBeDisabled();
  const bytes = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  expect(bytes.includes(Buffer.from('SECRET'))).toBe(false);
  await page.setInputFiles('input[type=file]', { name: 'redacted.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('redacted.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await expectCount(page, 'SECRET-TOKEN-42', 'No results');
  await expectCount(page, 'Page 2 alpha', 'No results'); // the whole page became an image
  await expectCount(page, 'Page 1 alpha', '1 of 1');
});

test('cancel apply changes nothing', async ({ page }) => {
  await openRedact(page);
  await markAllMatches(page, 'SECRET-TOKEN-42');
  await tool(page, 'Apply redactions').click();
  await applyDialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(marks(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /mark for redaction/i);
  await expectCount(page, 'SECRET-TOKEN-42', '1 of 1');
});

test('undo apply redactions', async ({ page }) => {
  await openRedact(page, 'annotated.pdf');
  await drag(page, 0, [[60, 60], [300, 120]]);
  await tool(page, 'Apply redactions').click();
  await applyDialog(page).getByRole('button', { name: 'Apply redactions' }).click();
  await expect(marks(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /apply redactions/i);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(marks(page)).toHaveCount(1);
  await expectCount(page, 'Page 1 alpha', '1 of 1');
  // the foreign annotations are back too
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await expect(page.getByRole('list', { name: 'Comments' }).getByText('Check this')).toBeVisible();
});

test('marked text across lines on a rotated page is gone after apply', async ({ page }) => {
  await openRedact(page, 'rotated-lines.pdf');
  await page.keyboard.press('x');
  await drag(page, 0, [[708, 76], [677, 225]], { size: [792, 612] });
  await expect(marks(page)).toHaveCount(2);
  await tool(page, 'Apply redactions').click();
  await applyDialog(page).getByRole('button', { name: 'Apply redactions' }).click();
  await expect(marks(page)).toHaveCount(0);
  await expectCount(page, 'secret line', 'No results');
  const c = page.getByTestId('page-0');
  expect(await c.evaluate((el: HTMLCanvasElement) => el.width > el.height)).toBe(true); // still landscape
});

test('saving with unapplied marks warns; apply and save removes the text', async ({ page }) => {
  await openRedact(page);
  await markAllMatches(page, 'SECRET-TOKEN-42');
  await page.getByRole('button', { name: 'Save' }).click();
  const warn = page.getByRole('dialog', { name: '1 redaction is marked but not applied' });
  await expect(warn).toBeVisible();
  await page.keyboard.press('Escape'); // dismiss = don't save
  await expect(warn).toBeHidden();
  await page.getByRole('button', { name: 'Save' }).click();
  const bytes = await download(page, () => warn.getByRole('button', { name: 'Apply and save' }).click());
  await expect(marks(page)).toHaveCount(0);
  await page.setInputFiles('input[type=file]', { name: 'r.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('r.pdf');
  await expectCount(page, 'SECRET-TOKEN-42', 'No results');
});

test('form changes keep redaction marks', async ({ page }) => {
  await openRedact(page, 'form.pdf');
  await drag(page, 0, [[60, 200], [300, 260]]);
  await expect(marks(page)).toHaveCount(1);
  await page.getByRole('tab', { name: 'Forms' }).click();
  await page.getByLabel('name', { exact: true }).fill('Ada');
  await page.getByLabel('name', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Clear form' }).click();
  await expect(page.getByLabel('name', { exact: true })).toHaveValue('');
  await expect(marks(page)).toHaveCount(1);
});

test('⌘Z does nothing while the apply dialog is open', async ({ page }) => {
  await openRedact(page);
  await drag(page, 0, [[100, 300], [300, 350]]);
  await tool(page, 'Apply redactions').click();
  await expect(applyDialog(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('Escape');
  await expect(marks(page)).toHaveCount(1);
});
