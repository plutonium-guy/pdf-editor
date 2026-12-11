import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

async function tool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  await page.getByRole('menuitem', { name }).click();
}
async function download(page: Page, trigger: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const chunks: Buffer[] = [];
  for await (const c of await dl.createReadStream()) chunks.push(c as Buffer);
  return { name: dl.suggestedFilename(), bytes: Buffer.concat(chunks) };
}
/** Count of clearly coloured pixels in the first page canvas. */
const colourful = (page: Page) =>
  page.getByTestId('page-0').evaluate((c: HTMLCanvasElement) => {
    if (!c.width) return -1;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.max(Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2]), Math.abs(d[i] - d[i + 2])) > 12) n++;
    return n;
  });

test('extract images', async ({ page }) => {
  await openFixture(page, 'scan.pdf');
  const { name, bytes } = await download(page, () => tool(page, 'Extract images'));
  expect(name).toBe('scan (page 1, image 1).png');
  expect([...bytes.subarray(1, 4)].map((b) => String.fromCharCode(b)).join('')).toBe('PNG');
});

test('extract images reports none', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await tool(page, 'Extract images');
  await expect(page.getByTestId('toast')).toHaveText('This PDF has no images to extract.');
});

test('grayscale', async ({ page }) => {
  await openFixture(page, 'scan.pdf');
  await expect.poll(() => colourful(page)).toBeGreaterThan(1000);
  await tool(page, 'Grayscale…');
  await page.getByRole('dialog', { name: 'Convert to greyscale' }).getByRole('button', { name: 'Convert' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /greyscale/i);
  await expect.poll(() => colourful(page)).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => colourful(page)).toBeGreaterThan(1000);
});

test('grayscale leaves pages whose text would move', async ({ page }) => {
  await openFixture(page, 'real-text.pdf');
  await tool(page, 'Grayscale…');
  await page.getByRole('dialog', { name: 'Convert to greyscale' }).getByRole('button', { name: 'Convert' }).click();
  await expect(page.getByTestId('toast')).toContainText('Kept colour on page 1');
});
