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
/** Names of the entries in a stored (uncompressed) zip. */
function zipNames(b: Buffer): string[] {
  const names: string[] = [];
  for (let i = 0; i + 30 < b.length; ) {
    if (b.readUInt32LE(i) !== 0x04034b50) break;
    const size = b.readUInt32LE(i + 18), n = b.readUInt16LE(i + 26), x = b.readUInt16LE(i + 28);
    names.push(b.subarray(i + 30, i + 30 + n).toString('utf8'));
    i += 30 + n + x + size;
  }
  return names;
}

test('export one page as png', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const { name, bytes } = await download(page, async () => {
    await tool(page, 'Export as images…');
    const dlg = page.getByRole('dialog', { name: 'Export as images' });
    await dlg.getByLabel('Format').selectOption('png');
    await dlg.getByLabel('Pages').fill('2');
    await dlg.getByRole('button', { name: 'Export' }).click();
  });
  expect(name).toBe('three-pages (page 2).png');
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  // 150 DPI default: 612 pt → 1275 px wide
  expect(bytes.readUInt32BE(16)).toBe(1275);
});

test('export images zip', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const { name, bytes } = await download(page, async () => {
    await tool(page, 'Export as images…');
    const dlg = page.getByRole('dialog', { name: 'Export as images' });
    await dlg.getByLabel('Resolution').selectOption('72');
    await dlg.getByRole('button', { name: 'Export' }).click();
  });
  expect(name).toBe('three-pages (images).zip');
  expect(zipNames(bytes)).toEqual(['three-pages (page 1).jpg', 'three-pages (page 2).jpg', 'three-pages (page 3).jpg']);
});

test('export text', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  const { name, bytes } = await download(page, () => tool(page, 'Export as text'));
  expect(name).toBe('three-pages.txt');
  const t = bytes.toString('utf8');
  expect(t).toContain('Page 2 alpha');
  expect(t.split('\f')).toHaveLength(3);
});

test('export text on a scan shows a hint', async ({ page }) => {
  await openFixture(page, 'scan.pdf');
  await tool(page, 'Export as text');
  await expect(page.getByTestId('toast')).toContainText('No text found');
});
