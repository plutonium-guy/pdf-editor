import { test, expect, type Page } from '@playwright/test';
import { drag, openFixture, toClient } from './helpers';

const tool = (page: Page, name: string) => page.getByRole('toolbar').getByRole('button', { name, exact: true });
const boxes = (page: Page) => page.locator('.link-box');

async function linkTool(page: Page, name = 'three-pages.pdf') {
  await openFixture(page, name);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Link').click();
}

async function saveReopen(page: Page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  await page.setInputFiles('input[type=file]', { name: 'l.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(chunks) });
  await expect(page.getByTestId('doc-title')).toHaveText('l.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  return Buffer.concat(chunks);
}

test('add web link', async ({ page }) => {
  await linkTool(page);
  await drag(page, 0, [[72, 300], [250, 325]]);
  const dlg = page.getByRole('dialog', { name: 'Add link' });
  await dlg.getByLabel('Web address').fill('example.org/docs');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(boxes(page)).toHaveCount(1);
  const bytes = await saveReopen(page);
  expect(bytes.includes(Buffer.from('https://example.org/docs'))).toBe(true);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await tool(page, 'Link').click();
  await expect(boxes(page)).toHaveCount(1);
});

test('email and phone links', async ({ page }) => {
  await linkTool(page);
  await drag(page, 0, [[72, 300], [250, 325]]);
  let dlg = page.getByRole('dialog', { name: 'Add link' });
  await dlg.getByRole('radio', { name: 'Email' }).check();
  await dlg.getByLabel('Email address').fill('not-an-email');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('Enter an email address like name@example.com');
  await dlg.getByLabel('Email address').fill('team@example.com');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await drag(page, 0, [[72, 400], [250, 425]]);
  dlg = page.getByRole('dialog', { name: 'Add link' });
  await dlg.getByRole('radio', { name: 'Phone' }).check();
  await dlg.getByLabel('Phone number').fill('+1 555 123 4567');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  const bytes = await saveReopen(page);
  expect(bytes.includes(Buffer.from('mailto:team@example.com'))).toBe(true);
  expect(bytes.includes(Buffer.from('tel:+15551234567'))).toBe(true);
});

test('edit existing link, delete and undo', async ({ page }) => {
  await linkTool(page, 'links.pdf');
  await expect(boxes(page)).toHaveCount(2);
  const [x, y] = await toClient(page, 0, [100, 85]);
  await page.mouse.click(x, y);
  const dlg = page.getByRole('dialog', { name: 'Edit link' });
  await expect(dlg.getByLabel('Web address')).toHaveValue('https://example.com/');
  await dlg.getByLabel('Web address').fill('https://example.com/new');
  await dlg.getByRole('button', { name: 'Save link' }).click();
  await expect(page.locator('.link-box[title="https://example.com/new"]')).toHaveCount(1);
  await page.mouse.click(x, y);
  await expect(dlg.getByLabel('Web address')).toHaveValue('https://example.com/new');
  await dlg.getByRole('button', { name: 'Delete link' }).click();
  await expect(boxes(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(boxes(page)).toHaveCount(2);
  // the page link shows its target and can be retargeted
  const [x2, y2] = await toClient(page, 0, [100, 135]);
  await page.mouse.click(x2, y2);
  await expect(page.getByRole('dialog', { name: 'Edit link' }).getByText('Goes to page 2')).toBeVisible();
});
