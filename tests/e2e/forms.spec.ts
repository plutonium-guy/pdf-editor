import { test, expect, type Page } from '@playwright/test';
import { countPixels, openFixture, undoButton } from './helpers';

async function openForms(page: Page, name = 'form.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Forms' }).click();
}

const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });

async function saveAndReopen(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const bytes = Buffer.from(await (await dl.createReadStream()).toArray().then((c) => Buffer.concat(c)));
  await page.setInputFiles('input[type=file]', { name: 'again.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('again.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}

test('forms tab enabled when document has fields', async ({ page }) => {
  await openForms(page);
  await expect(field(page, 'name')).toBeVisible();
  await expect(field(page, 'notes')).toBeVisible();
  await expect(page.getByText('This PDF has no form fields')).toHaveCount(0);
  await openForms(page, 'three-pages.pdf');
  await expect(page.getByText('This PDF has no form fields')).toBeVisible();
});

test('fill text field and save round-trip', async ({ page }) => {
  await openForms(page);
  await field(page, 'name').fill('Ada');
  await field(page, 'name').press('Tab');
  await expect(undoButton(page)).toBeEnabled();
  await saveAndReopen(page);
  await page.getByRole('tab', { name: 'Forms' }).click();
  await expect(field(page, 'name')).toHaveValue('Ada');
});

test('checkbox and radio', async ({ page }) => {
  await openForms(page);
  await field(page, 'agree').check();
  await field(page, 'size: M').check();
  await expect(field(page, 'size: M')).toBeChecked();
  await field(page, 'size: L').check();
  await expect(field(page, 'size: M')).not.toBeChecked();
  await expect(undoButton(page)).toBeEnabled();
  await saveAndReopen(page);
  await page.getByRole('tab', { name: 'Forms' }).click();
  await expect(field(page, 'agree')).toBeChecked();
  await expect(field(page, 'size: L')).toBeChecked();
  await expect(field(page, 'size: S')).not.toBeChecked();
});

test('dropdown and list', async ({ page }) => {
  await openForms(page);
  await field(page, 'color').selectOption('Green');
  await field(page, 'fruit').selectOption('Pear');
  await saveAndReopen(page);
  await page.getByRole('tab', { name: 'Forms' }).click();
  await expect(field(page, 'color')).toHaveValue('Green');
  await expect(field(page, 'fruit')).toHaveValue('Pear');
});

test('form undo after blur', async ({ page }) => {
  await openForms(page);
  const name = field(page, 'name');
  await name.fill('Ada');
  // While focused, ⌘Z belongs to the input (the app's history is untouched).
  await page.keyboard.press('ControlOrMeta+z');
  await expect(undoButton(page)).toBeDisabled();
  await name.fill('Ada');
  await name.press('Enter');
  await expect(undoButton(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(name).toHaveValue('');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(name).toHaveValue('Ada');
  // ⌘Z with focus outside any field reverts the committed value
  await page.locator('.canvas-area').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(name).toHaveValue('');
});

test('radio undo with nothing selected before', async ({ page }) => {
  await openForms(page);
  await field(page, 'size: S').check();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(field(page, 'size: S')).not.toBeChecked();
  await expect(field(page, 'size: M')).not.toBeChecked();
});

test('clear form is one undo step', async ({ page }) => {
  await openForms(page);
  await field(page, 'name').fill('Ada');
  await field(page, 'name').press('Enter');
  await field(page, 'agree').check();
  await expect(field(page, 'agree')).toBeChecked();
  await page.getByRole('button', { name: 'Clear form' }).click();
  await expect(field(page, 'name')).toHaveValue('');
  await expect(field(page, 'agree')).not.toBeChecked();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(field(page, 'name')).toHaveValue('Ada');
  await expect(field(page, 'agree')).toBeChecked();
});

test('flatten on save', async ({ page }) => {
  await openForms(page);
  await field(page, 'name').fill('Ada');
  await field(page, 'name').press('Enter');
  await page.getByLabel('Flatten when saving').check();
  await saveAndReopen(page);
  await expect(page.getByText('Saved with form fields flattened')).toBeVisible();
  await page.getByRole('tab', { name: 'Forms' }).click();
  await expect(page.getByText('This PDF has no form fields')).toBeVisible();
  // the value is now page content: dark text pixels inside the old field box (160, 70, 200×22)
  expect(await countPixels(page, 0, [160, 70, 200, 22], 'dark')).toBeGreaterThan(20);
});

test('highlight toggle', async ({ page }) => {
  await openForms(page);
  const layer = page.locator('.form-layer').first();
  await expect(layer).toHaveAttribute('data-highlight', 'true');
  await page.getByRole('button', { name: 'Highlight fields' }).click();
  await expect(layer).toHaveAttribute('data-highlight', 'false');
  await expect(page.getByRole('button', { name: 'Highlight fields' })).toHaveAttribute('aria-pressed', 'false');
});

test('form controls only in the Forms tab', async ({ page }) => {
  await openForms(page);
  await expect(field(page, 'name')).toBeVisible();
  await page.getByRole('tab', { name: 'View' }).click();
  await expect(field(page, 'name')).toHaveCount(0);
});

test('flatten setting does not carry over to the next document', async ({ page }) => {
  await openForms(page);
  await page.getByLabel('Flatten when saving').check();
  await page.setInputFiles('input[type=file]', 'tests/fixtures/form.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('tab', { name: 'Forms' }).click();
  await expect(page.getByLabel('Flatten when saving')).not.toBeChecked();
});

test('double-clicking a checkbox leaves screen and document in agreement', async ({ page }) => {
  await openForms(page);
  await field(page, 'agree').dblclick();
  await page.waitForTimeout(300);
  const shown = await field(page, 'agree').isChecked();
  await saveAndReopen(page);
  await page.getByRole('tab', { name: 'Forms' }).click();
  if (shown) await expect(field(page, 'agree')).toBeChecked();
  else await expect(field(page, 'agree')).not.toBeChecked();
});

test('⌘Z with a checkbox focused undoes its change', async ({ page }) => {
  await openForms(page);
  await field(page, 'agree').check();
  await expect(undoButton(page)).toBeEnabled();
  await expect(field(page, 'agree')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field(page, 'agree')).not.toBeChecked();
});
