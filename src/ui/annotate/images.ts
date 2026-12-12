/**
 * Images: insert a picture (an own image annotation, like a signature: move, resize, rotate,
 * delete), and delete images that are part of the PDF's page content.
 */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import type { AnnotStore } from '../../edit/annotations';
import type { Engine } from '../../engine/client';
import type { AnnotData, ImageData as Rgba, Rect } from '../../engine/protocol';
import { runStructural } from '../../edit/structure';
import type { AnnotateTools } from './tools';
import type { Selection } from './selection';
import { showToast } from '../toast';
import { jpegComponents, jpegOrientation, stripJpegMetadata } from '../../edit/image-files';

const MAX_SIDE = 2000;

/**
 * Decodes a picture to RGBA, at most MAX_SIDE px on its longer side. An upright grey or RGB
 * JPEG that needs no downscaling is kept as the JPEG file itself (metadata removed): re-encoded as pixels, a
 * photo would be several times larger in the PDF.
 */
export async function decodeImage(file: Blob): Promise<Rgba> {
  const bmp = await createImageBitmap(file);
  try {
    if (Math.max(bmp.width, bmp.height) <= MAX_SIDE) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const c = jpegComponents(bytes);
      if ((c === 1 || c === 3) && jpegOrientation(bytes) === 1) {
        // Without EXIF & co.: the photo's location and camera details stay off the PDF.
        return { width: bmp.width, height: bmp.height, rgba: new Uint8Array(0), jpeg: stripJpegMetadata(bytes) };
      }
    }
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const [w, h] = [Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k))];
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0, w, h);
    return { width: w, height: h, rgba: new Uint8Array(g.getImageData(0, 0, w, h).data.buffer) };
  } finally {
    bmp.close();
  }
}

/** The rect after a quarter turn about its centre. */
export function turnRect([x, y, w, h]: Rect): Rect {
  return [x + (w - h) / 2, y + (h - w) / 2, h, w];
}

export class ImageTools {
  private picker: HTMLInputElement;
  private pageImage: { el: HTMLElement; page: number; index: number } | null = null;

  constructor(
    private app: App,
    private viewer: Viewer,
    private store: () => AnnotStore | null,
    private tools: AnnotateTools,
    private selection: Selection,
  ) {
    this.picker = document.createElement('input');
    this.picker.type = 'file';
    this.picker.accept = 'image/png,image/jpeg,image/webp';
    this.picker.hidden = true;
    this.picker.setAttribute('aria-label', 'Image file');
    this.picker.addEventListener('change', () => {
      const f = this.picker.files?.[0];
      this.picker.value = '';
      if (f) void this.insert(f);
    });
    app.root.append(this.picker);
    tools.onInsertImage = () => this.picker.click();
    viewer.el.addEventListener('pointerup', (e) => void this.maybePageImage(e));
    viewer.el.addEventListener('pointerdown', (e) => {
      if (!this.pageImage?.el.contains(e.target as Node)) this.clearPageImage();
    });
    tools.onChange(() => this.clearPageImage());
    selection.onChange(() => {
      if (selection.selected) this.clearPageImage();
    });
  }

  async insert(file: File): Promise<void> {
    const s = this.store();
    if (!s || !this.app.doc) return;
    let image: Rgba;
    try {
      image = await decodeImage(file);
    } catch {
      showToast('That file isn’t an image this browser can read.', 'error');
      return;
    }
    const page = this.viewer.currentPage();
    const [pw, ph] = this.viewer.pageSize(page);
    // Natural size at 96 dpi, at most half the page.
    let w = Math.min(image.width * 0.75, pw * 0.5);
    let h = (w * image.height) / image.width;
    if (h > ph * 0.5) [w, h] = [(ph * 0.5 * image.width) / image.height, ph * 0.5];
    const rect: Rect = [(pw - w) / 2, (ph - h) / 2, w, h];
    const data: AnnotData = { kind: 'image', rect, rects: [], paths: [], color: '#000000', opacity: 1, width: 1, fill: null, text: null, fontSize: null, image };
    try {
      const id = await s.create(page, data);
      this.tools.setTool('select');
      this.selection.select(id);
    } catch (e) {
      showToast(`Couldn't insert the image: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  private async maybePageImage(e: PointerEvent): Promise<void> {
    if (this.app.ribbon.activeTab !== 'annotate' || this.tools.tool !== 'select' || e.button !== 0) return;
    // The selection layer may have captured the pointer, so find the page under the point.
    const slot = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList.contains('page-slot')) as HTMLElement | undefined;
    const eng: Engine | null = this.app.engineNow;
    if (!slot || !eng) return;
    const page = Number(slot.dataset.page);
    const at = this.viewer.clientToPage(page, e.clientX, e.clientY);
    // Let the annotation selection handle the click first.
    await new Promise((r) => setTimeout(r, 0));
    if (this.selection.selected) return;
    const hit = await eng.imageObjectAt(page, at);
    this.clearPageImage();
    if (!hit) return;
    const el = document.createElement('div');
    el.className = 'pageimage-selection';
    place(el, hit.rect);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn sm pageimage-delete';
    del.textContent = 'Delete image';
    del.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    del.addEventListener('click', () => void this.deletePageImage(page, hit.index));
    el.append(del);
    this.viewer.overlay(page).append(el);
    this.pageImage = { el, page, index: hit.index };
  }

  private clearPageImage(): void {
    this.pageImage?.el.remove();
    this.pageImage = null;
  }

  private async deletePageImage(page: number, index: number): Promise<void> {
    this.clearPageImage();
    try {
      await runStructural(this.app, 'Delete image', async (e) => e.imageDelete(page, index), { pagesChanged: false });
    } catch (e) {
      showToast(`Couldn't delete the image: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }
}

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
