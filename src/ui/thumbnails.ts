import { RenderScheduler } from '../engine/scheduler';

const THUMB_W = 120;
const THUMB_H = 156;
/** CSS px per point so the page fits a THUMB_W × THUMB_H box. */
const fit = (w: number, h: number) => Math.min(THUMB_W / w, THUMB_H / h);
const LRU_MAX = 100;

/**
 * Left-panel page thumbnails. Rendered lazily as they scroll into view; at most LRU_MAX
 * thumbnail bitmaps are kept.
 */
export class Thumbnails {
  readonly el: HTMLElement;
  private items: HTMLButtonElement[] = [];
  private canvases: HTMLCanvasElement[] = [];
  private sizes: [number, number][] = [];
  private lru = new Map<number, true>();
  private scheduler: RenderScheduler;
  private observer: IntersectionObserver;
  private current = -1;

  constructor(render: (i: number, s: number) => Promise<ImageBitmap>, private onPick: (page: number) => void) {
    this.scheduler = new RenderScheduler(render);
    this.el = document.createElement('div');
    this.el.className = 'thumbs';
    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
      root: null,
      rootMargin: '300px 0px',
    });
  }

  load(sizes: [number, number][]): void {
    this.clear();
    this.sizes = sizes;
    const frag = document.createDocumentFragment();
    sizes.forEach(([w, h], i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb';
      b.setAttribute('aria-label', `Page ${i + 1}`);
      b.dataset.page = String(i);
      const c = document.createElement('canvas');
      c.width = 0;
      c.height = 0;
      c.style.width = `${Math.round(w * fit(w, h))}px`;
      c.style.height = `${Math.round(h * fit(w, h))}px`;
      const n = document.createElement('span');
      n.textContent = String(i + 1);
      b.append(c, n);
      b.addEventListener('click', () => this.onPick(i));
      frag.append(b);
      this.items.push(b);
      this.canvases.push(c);
      this.observer.observe(b);
    });
    this.el.append(frag);
    this.setCurrent(0);
  }

  clear(): void {
    this.observer.disconnect();
    this.scheduler.cancelAllExcept(new Set());
    this.el.replaceChildren();
    this.items = [];
    this.canvases = [];
    this.lru.clear();
    this.current = -1;
  }

  setCurrent(page: number): void {
    if (page === this.current) return;
    this.items[this.current]?.removeAttribute('aria-current');
    this.current = page;
    const it = this.items[page];
    if (!it) return;
    it.setAttribute('aria-current', 'page');
    const box = it.getBoundingClientRect();
    const panel = this.el.parentElement?.getBoundingClientRect();
    if (panel && (box.top < panel.top || box.bottom > panel.bottom)) it.scrollIntoView({ block: 'nearest' });
  }

  /** Drops cached thumbnails so they re-render (after an edit). */
  invalidate(pages?: number[]): void {
    for (const i of pages ?? [...this.lru.keys()]) this.release(i);
    for (const b of this.items) {
      this.observer.unobserve(b);
      this.observer.observe(b);
    }
  }

  private release(i: number): void {
    const c = this.canvases[i];
    if (c) {
      c.width = 0;
      c.height = 0;
      delete c.dataset.rendered;
    }
    this.lru.delete(i);
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const i = Number((e.target as HTMLElement).dataset.page);
      if (this.lru.has(i)) {
        this.lru.delete(i);
        this.lru.set(i, true);
        continue;
      }
      const [w, h] = this.sizes[i];
      const scale = fit(w, h) * (window.devicePixelRatio || 1);
      void this.scheduler.request(i, scale, i).then((bmp) => {
        if (!bmp) return;
        const c = this.canvases[i];
        if (!c?.isConnected) return bmp.close();
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        c.dataset.rendered = 'true';
        this.lru.set(i, true);
        while (this.lru.size > LRU_MAX) this.release(this.lru.keys().next().value!);
      });
    }
  }
}
