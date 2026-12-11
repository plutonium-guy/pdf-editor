/** Conversions out of the document: pages as JPG/PNG images, and plain text. */
import type { App } from '../app';
import { baseName, downloadBlob, downloadBytes } from '../save';
import { formDialog } from '../pages/page-tools';
import { parseRanges } from '../pages/ranges';
import { crc32, zipBlobs } from '../pages/zip';
import { showToast } from '../toast';

/** Longest side we render, whatever the DPI (keeps huge pages within canvas limits). */
const MAX_PX = 12000;

export async function exportImages(app: App): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  const n = doc.info.pageCount;
  const v = await formDialog(
    'Export as images',
    `<div class="field-row">
       <label class="field"><span>Format</span><select name="format" aria-label="Format"><option value="jpg">JPG</option><option value="png">PNG</option></select></label>
       <label class="field"><span>Resolution</span><select name="dpi" aria-label="Resolution"><option value="72">72 DPI (screen)</option><option value="150" selected>150 DPI</option><option value="300">300 DPI (print)</option></select></label>
     </div>
     <label class="field"><span>Pages</span><input class="text-input" name="pages" aria-label="Pages" placeholder="All pages (or e.g. 1-3, 5)"></label>`,
    'Export',
    (x) => {
      const r = x.pages.trim() ? parseRanges(x.pages, n) : null;
      return r && 'error' in r ? r.error : null;
    },
  );
  if (!v) return;
  const r = v.pages.trim() ? parseRanges(v.pages, n) : null;
  const pages = r && !('error' in r) ? [...new Set(r.flat())].sort((a, b) => a - b) : [...Array(n).keys()];
  const png = v.format === 'png';
  const e = await app.getEngine();
  const base = baseName(doc.name);
  // Encoded pages are kept as Blobs (the browser may hold them on disk), never as one buffer.
  const files: { name: string; blob: Blob; size: number; crc: number }[] = [];
  for (const [k, p] of pages.entries()) {
    if (app.doc !== doc) return showToast('Export stopped: another document was opened.');
    if (pages.length > 5) showToast(`Exporting page ${k + 1} of ${pages.length}…`);
    const [w, h] = doc.info.pageSizes[p];
    const scale = Math.min(Number(v.dpi) / 72, MAX_PX / Math.max(w, h));
    // One page at a time: the bitmap is released before the next render.
    const bmp = await e.render(p, scale);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff'; // JPEG has no transparency
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await c.convertToBlob(png ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.85 });
    files.push({ name: `${base} (page ${p + 1}).${png ? 'png' : 'jpg'}`, blob, size: blob.size, crc: crc32(new Uint8Array(await blob.arrayBuffer())) });
  }
  if (app.doc !== doc) return showToast('Export stopped: another document was opened.');
  if (files.length === 1) downloadBlob(files[0].blob, files[0].name);
  else {
    try {
      downloadBlob(zipBlobs(files), `${base} (images).zip`);
    } catch (err) {
      return showToast((err as Error).message, 'error');
    }
  }
  if (pages.length > 5) showToast(`Exported ${pages.length} pages.`);
}

export async function exportText(app: App): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  const e = await app.getEngine();
  const pages: string[] = [];
  for (let p = 0; p < doc.info.pageCount; p++) {
    if (app.doc !== doc) return showToast('Export stopped: another document was opened.');
    pages.push(await e.pageText(p));
  }
  if (app.doc !== doc) return showToast('Export stopped: another document was opened.');
  if (!pages.some((t) => t.trim())) return showToast('No text found — try Recognize text (OCR) first.');
  downloadBytes(new TextEncoder().encode(pages.join('\f')), `${baseName(doc.name)}.txt`, 'text/plain;charset=utf-8');
}
