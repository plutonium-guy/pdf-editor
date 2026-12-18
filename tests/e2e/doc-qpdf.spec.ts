import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { countPixels, openFixture } from './helpers';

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

/** Opens Compress… and confirms the dialog at `level`. */
async function compress(page: Page, level = 'Lossless') {
  await tool(page, 'Compress…');
  const dlg = page.getByRole('dialog', { name: 'Compress' });
  await dlg.getByRole('radio', { name: new RegExp(`^${level}`) }).check();
  await dlg.getByRole('button', { name: 'Compress' }).click();
}

/** A photo-like PNG (smooth gradients plus grain) that Flate can't shrink much. */
function photoPng(path: string, w: number, h: number) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x * 255) / w + rnd() * 30;
      raw[o + 1] = (y * 255) / h + rnd() * 30;
      raw[o + 2] = 128 + Math.sin(x / 40) * 60 + rnd() * 30;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(path, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

test('compress images shrinks an inserted photo well below a normal save', async ({ page }, info) => {
  const png = info.outputPath('photo.png');
  photoPng(png, 1200, 900);
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Annotate' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('toolbar').getByRole('button', { name: 'Insert image', exact: true }).click()]);
  await chooser.setFiles(png);
  await expect(page.locator('.annot-selection')).toBeVisible();
  const plain = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  // Image work runs off the main thread so big scans can't freeze the page.
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  const small = await download(page, () => compress(page, 'Balanced'));
  expect(small.bytes.length).toBeLessThan(plain.bytes.length * 0.5);
  expect(workers.some((u) => /compress/.test(u))).toBe(true);
  await expect(page.getByTestId('toast')).toContainText('→');
  // Still a valid PDF that shows the picture.
  await page.setInputFiles('input[type=file]', { name: 'small.pdf', mimeType: 'application/pdf', buffer: small.bytes });
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });
});

/** A one-image PDF: photo.jpg (red left half, blue right) carrying EXIF orientation 6,
 * drawn over a 72×45 pt page. PDF readers ignore EXIF; so must Compress. */
function exifJpegPdf(): Buffer {
  const photo = readFileSync('tests/fixtures/photo.jpg');
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const jpeg = Buffer.concat([photo.subarray(0, 2), app1, photo.subarray(2)]);
  const content = Buffer.from('q 72 0 0 45 0 0 cm /Im0 Do Q');
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offs: number[] = [];
  const len = () => parts.reduce((n, p) => n + p.length, 0);
  const obj = (head: string, stream?: Buffer) => {
    offs.push(len());
    parts.push(Buffer.from(head));
    if (stream) parts.push(Buffer.from('stream\n'), stream, Buffer.from('\nendstream'));
    parts.push(Buffer.from('\nendobj\n'));
  };
  obj('1 0 obj <</Type/Catalog/Pages 2 0 R>>');
  obj('2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>>');
  obj('3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 72 45]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>');
  obj(`4 0 obj <</Type/XObject/Subtype/Image/Width 160/Height 100/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>`, jpeg);
  obj(`5 0 obj <</Length ${content.length}>>`, content);
  const x = len();
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer <</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`));
  return Buffer.concat(parts);
}

test('compress ignores EXIF orientation inside a page JPEG, like PDF readers do', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', { name: 'exif.pdf', mimeType: 'application/pdf', buffer: exifJpegPdf() });
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });
  const small = await download(page, () => compress(page, 'Smallest'));
  await expect(page.getByTestId('toast')).toContainText('1 image recompressed');
  await page.setInputFiles('input[type=file]', { name: 'small.pdf', mimeType: 'application/pdf', buffer: small.bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('small.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });
  // Still red on the left, blue on the right (not turned a quarter).
  await expect.poll(() => countPixels(page, 0, [4, 4, 28, 37], 'red', 72)).toBeGreaterThan(50);
  expect(await countPixels(page, 0, [40, 4, 28, 37], 'blue', 72)).toBeGreaterThan(50);
  // Turned, the bottom of the left half would be blue.
  expect(await countPixels(page, 0, [4, 25, 28, 16], 'blue', 72)).toBe(0);
  expect(await countPixels(page, 0, [40, 4, 28, 16], 'red', 72)).toBe(0);
});

test('if the image step fails, Compress still saves the lossless result', async ({ page }) => {
  await openFixture(page, 'big.pdf');
  await page.route(/pdf-lib/, (r) => r.abort());
  const { bytes } = await download(page, () => compress(page, 'Balanced'));
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
  await expect(page.getByTestId('toast')).toContainText(/images couldn’t be recompressed/i);
});

test('compress downloads a smaller (or same) file and reports sizes', async ({ page }) => {
  await openFixture(page, 'big.pdf');
  const { name, bytes } = await download(page, () => compress(page));
  expect(name).toBe('big.pdf');
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
  await expect(page.getByTestId('toast')).toContainText(/→|already compact/);
});

test('protect with a password, then the saved file asks for it', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await tool(page, 'Protect with password…');
  const dlg = page.getByRole('dialog', { name: 'Protect with password' });
  await dlg.getByLabel('Password', { exact: true }).fill('pw1234');
  await dlg.getByLabel('Confirm password').fill('pw1234');
  await dlg.getByLabel('Allow printing').uncheck();
  await dlg.getByRole('button', { name: 'Protect' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /protect/i);
  const { bytes } = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  await page.setInputFiles('input[type=file]', { name: 'p.pdf', mimeType: 'application/pdf', buffer: bytes });
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await expect(pw).toBeVisible();
  await pw.getByLabel('Password').fill('pw1234');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
});

test('remove the password', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await pw.getByLabel('Password').fill('secret');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await tool(page, 'Remove password');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /remove password/i);
  const { bytes } = await download(page, () => page.getByRole('button', { name: 'Save' }).click());
  await page.setInputFiles('input[type=file]', { name: 'u.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByTestId('doc-title')).toHaveText('u.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
});

test('a damaged file offers repair', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/corrupt.pdf');
  const dlg = page.getByRole('dialog', { name: 'This PDF looks damaged' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Try to repair' }).click();
  await expect(page.getByTestId('toast')).toContainText('couldn’t be repaired');
});

async function openEncrypted(page: Page) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const pw = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await pw.getByLabel('Password').fill('secret');
  await pw.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
}
async function menuItems(page: Page) {
  await page.getByRole('button', { name: 'Document tools' }).click();
  const items = await page.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  return items;
}

test('undo protect puts the menu back', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await tool(page, 'Protect with password…');
  const dlg = page.getByRole('dialog', { name: 'Protect with password' });
  await dlg.getByLabel('Password', { exact: true }).fill('pw1234');
  await dlg.getByLabel('Confirm password').fill('pw1234');
  await dlg.getByRole('button', { name: 'Protect' }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /protect/i);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => menuItems(page)).toContain('Protect with password…');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => menuItems(page)).toContain('Remove password');
});

test('undo remove password puts the protection back', async ({ page }) => {
  await openEncrypted(page);
  await tool(page, 'Remove password');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', /remove password/i);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => menuItems(page)).toContain('Remove password');
});

test('compress a protected document keeps the password', async ({ page }) => {
  await openEncrypted(page);
  const { bytes } = await download(page, () => compress(page, 'Balanced'));
  await page.setInputFiles('input[type=file]', { name: 'c.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(page.getByRole('dialog', { name: 'This PDF is password-protected' })).toBeVisible();
});

test('a failed compress leaves the document unsaved', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Pages' }).click();
  await page.getByRole('option', { name: 'Page 1', exact: true }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Rotate right' }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-dirty', 'true');
  await page.route(/qpdf.*\.wasm/, (r) => r.abort());
  await compress(page);
  await expect(page.getByTestId('toast')).toContainText(/Couldn|failed/);
  await expect(page.locator('.app')).toHaveAttribute('data-dirty', 'true');
});
