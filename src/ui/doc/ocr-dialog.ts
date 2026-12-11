/** "Recognize text (OCR)": choose pages, recognise them with progress and Cancel, then add
 * one invisible text layer per page as a single undo step. */
import type { App } from '../app';
import type { OcrWord } from '../../engine/protocol';
import { runStructural } from '../../edit/structure';
import { formDialog } from '../pages/page-tools';
import { parseRanges } from '../pages/ranges';
import { showToast } from '../toast';

/** 300 DPI, capped so very large pages stay within memory. */
const DPI = 300;
const MAX_PX = 4000;

class Cancelled extends Error {}

function progressDialog(onCancel: () => void): { set(text: string): void; close(): void } {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'ocr-p-t');
  dlg.innerHTML = `<div class="dialog-body"><h2 id="ocr-p-t">Recognizing text</h2><p role="status" class="muted">Loading the OCR engine…</p>
    <div class="dialog-actions"><button type="button" class="btn">Cancel</button></div></div>`;
  const status = dlg.querySelector('p')!;
  const cancel = () => {
    onCancel();
    close();
  };
  const close = () => {
    if (dlg.open) dlg.close();
    dlg.remove();
  };
  dlg.querySelector('button')!.addEventListener('click', cancel);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    cancel();
  });
  document.body.append(dlg);
  dlg.showModal();
  return { set: (t) => (status.textContent = t), close };
}

export async function recognizeText(app: App): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  const n = doc.info.pageCount;
  const v = await formDialog(
    'Recognize text (OCR)',
    `<p class="muted small">Makes scanned pages searchable and selectable by adding invisible English text over them. Runs on this device.</p>
     <div class="field-checks" style="flex-direction:column">
       <label><input type="radio" name="which" value="empty" checked> Pages without text</label>
       <label><input type="radio" name="which" value="all"> All pages</label>
       <label><input type="radio" name="which" value="range"> Pages: <input class="text-input" name="range" aria-label="Page range" placeholder="e.g. 1-3, 5"></label>
     </div>`,
    'Recognize',
    (x) => {
      if (x.which !== 'range') return null;
      const r = parseRanges(x.range, n);
      return 'error' in r ? r.error : null;
    },
  );
  if (!v) return;
  const e = await app.getEngine();
  let pages: number[];
  if (v.which === 'range') pages = [...new Set((parseRanges(v.range, n) as number[][]).flat())].sort((a, b) => a - b);
  else pages = [...Array(n).keys()];
  if (v.which === 'empty') {
    const empty: number[] = [];
    for (const p of pages) if (!(await e.pageText(p)).trim()) empty.push(p);
    if (!empty.length) return showToast('Every page already has text. Choose “All pages” to recognize them anyway.');
    pages = empty;
  }

  const { recognize, stopOcr } = await import('../../ocr/ocr');
  let cancelled = false;
  const progress = progressDialog(() => {
    cancelled = true;
    stopOcr();
  });
  // Results belong to this document only: if another one is opened meanwhile, stop.
  const watch = setInterval(() => {
    if (app.doc !== doc && !cancelled) {
      cancelled = true;
      stopOcr();
      progress.close();
    }
  }, 150);
  const layers: { page: number; words: OcrWord[] }[] = [];
  try {
    for (const [k, p] of pages.entries()) {
      if (k > 0 || layers.length) progress.set(`Page ${k + 1} of ${pages.length}`);
      const [w, h] = doc.info.pageSizes[p];
      const scale = Math.min(DPI / 72, MAX_PX / Math.max(w, h));
      // Content only: annotation and form text must not become hidden page text.
      if (cancelled || app.doc !== doc) throw new Cancelled();
      const bmp = await e.render(p, scale, true);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bmp, 0, 0);
      bmp.close();
      const png = await c.convertToBlob({ type: 'image/png' });
      if (cancelled) throw new Cancelled();
      if (k === 0) progress.set(`Page 1 of ${pages.length}`);
      const boxes = await recognize(png);
      if (cancelled) throw new Cancelled();
      // Rendered as displayed, so pixel boxes map straight to display points.
      const words = boxes.map((b) => ({ text: b.text, rect: b.box.map((x) => x / scale) as OcrWord['rect'] }));
      if (words.length) layers.push({ page: p, words });
    }
  } catch (err) {
    clearInterval(watch);
    progress.close();
    if (cancelled || err instanceof Cancelled) return;
    showToast(`Couldn’t recognize text: ${(err as { message?: string }).message ?? err}`, 'error');
    return;
  }
  clearInterval(watch);
  progress.close();
  if (cancelled || app.doc !== doc) return;
  if (!layers.length) return showToast('No text was recognized.');
  await runStructural(app, 'Recognize text', async (en) => {
    for (const l of layers) await en.addTextLayer(l.page, l.words);
  }, { pagesChanged: false });
  showToast(`Recognized text on ${layers.length} page${layers.length === 1 ? '' : 's'}.`);
}
