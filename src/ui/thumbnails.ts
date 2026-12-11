import { RenderScheduler } from '../engine/scheduler';

const THUMB_W = 120;
const THUMB_H = 156;
/** CSS px per point so a w × h page fits a box. */
export const fitIn = (boxW: number, boxH: number) => (w: number, h: number) => Math.min(boxW / w, boxH / h);
const fit = fitIn(THUMB_W, THUMB_H);

/**
 * Rendered-thumbnail bookkeeping: least recently shown first; thumbnails on (or near) screen
 * are never evicted, even if that keeps more than `max`.
 */
export class ThumbLru {
  private order = new Map<number, true>();
  private visible = new Set<number>();

  constructor(private max: number) {}

  has(i: number): boolean {
    return this.order.has(i);
  }

  /** Marks `i` most recently shown. */
  touch(i: number): void {
    if (!this.order.has(i)) return;
    this.order.delete(i);
    this.order.set(i, true);
  }

  setVisible(i: number, on: boolean): void {
    if (on) this.visible.add(i);
    else this.visible.delete(i);
  }

  isVisible(i: number): boolean {
    return this.visible.has(i);
  }

  visibleSet(): Set<number> {
    return new Set(this.visible);
  }

  /** Records a finished render; returns the thumbnails to release. */
  rendered(i: number): number[] {
    this.order.delete(i);
    this.order.set(i, true);
    const out: number[] = [];
    for (const k of this.order.keys()) {
      if (this.order.size <= this.max) break;
      if (k === i || this.visible.has(k)) continue;
      this.order.delete(k);
      out.push(k);
    }
    return out;
  }

  delete(i: number): void {
    this.order.delete(i);
  }

  keys(): number[] {
    return [...this.order.keys()];
  }

  clear(): void {
    this.order.clear();
    this.visible.clear();
  }
}

/**
 * Renders page canvases lazily as they scroll into view, keeping at most `max` bitmaps
 * (least recently shown are released). Used by the thumbnail panel and the Pages grid.
 */
export class LazyThumbs {
  private canvases: HTMLCanvasElement[] = [];
  private items: HTMLElement[] = [];
  private sizes: [number, number][] = [];
  private lru: ThumbLru;
  private scheduler: RenderScheduler;
  private observer: IntersectionObserver;

  constructor(
    render: (i: number, s: number) => Promise<ImageBitmap>,
    private opts: { max: number; fit: (w: number, h: number) => number; root?: Element | null; margin?: string },
  ) {
    this.scheduler = new RenderScheduler(render);
    this.lru = new ThumbLru(opts.max);
    this.observer = new IntersectionObserver((entries) => this.onIntersect(entries), {
      root: opts.root ?? null,
      rootMargin: opts.margin ?? '300px 0px',
    });
  }

  /** Sizes a canvas for page size (w, h). */
  styleCanvas(c: HTMLCanvasElement, [w, h]: [number, number]): void {
    c.width = 0;
    c.height = 0;
    const k = this.opts.fit(w, h);
    c.style.width = `${Math.round(w * k)}px`;
    c.style.height = `${Math.round(h * k)}px`;
  }

  /** Starts watching `items` (one per page, each holding `canvases[i]`). */
  attach(items: HTMLElement[], canvases: HTMLCanvasElement[], sizes: [number, number][]): void {
    this.clear();
    this.items = items;
    this.canvases = canvases;
    this.sizes = sizes;
    for (const it of items) this.observer.observe(it);
  }

  clear(): void {
    this.observer.disconnect();
    this.scheduler.cancelAllExcept(new Set());
    this.items = [];
    this.canvases = [];
    this.lru.clear();
  }

  /** Drops cached bitmaps so they re-render (after an edit). */
  invalidate(pages?: number[]): void {
    for (const i of pages ?? this.lru.keys()) this.release(i);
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
    let left = false;
    for (const e of entries) {
      const i = this.items.indexOf(e.target as HTMLElement);
      if (i < 0) continue;
      this.lru.setVisible(i, e.isIntersecting);
      if (!e.isIntersecting) {
        left = true;
        continue;
      }
      if (this.lru.has(i)) {
        this.lru.touch(i);
        continue;
      }
      const [w, h] = this.sizes[i];
      const scale = this.opts.fit(w, h) * (window.devicePixelRatio || 1);
      const canvas = this.canvases[i];
      void this.scheduler.request(i, scale, i).then((bmp) => {
        if (!bmp) return;
        if (!canvas.isConnected || this.canvases[i] !== canvas) return bmp.close();
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        canvas.dataset.rendered = 'true';
        for (const k of this.lru.rendered(i)) this.release(k);
      });
    }
    // Scrolled past: drop renders that haven't started for thumbnails no longer near the view.
    if (left) this.scheduler.cancelAllExcept(this.lru.visibleSet());
  }
}

/** Left-panel page thumbnails (lazy, at most 100 bitmaps kept). */
export class Thumbnails {
  readonly el: HTMLElement;
  private items: HTMLButtonElement[] = [];
  private lazy: LazyThumbs;
  private current = -1;

  constructor(render: (i: number, s: number) => Promise<ImageBitmap>, private onPick: (page: number) => void) {
    this.el = document.createElement('div');
    this.el.className = 'thumbs';
    this.lazy = new LazyThumbs(render, { max: 100, fit });
  }

  load(sizes: [number, number][]): void {
    this.clear();
    const frag = document.createDocumentFragment();
    const canvases: HTMLCanvasElement[] = [];
    sizes.forEach((size, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb';
      b.setAttribute('aria-label', `Page ${i + 1}`);
      b.dataset.page = String(i);
      const c = document.createElement('canvas');
      this.lazy.styleCanvas(c, size);
      const n = document.createElement('span');
      n.textContent = String(i + 1);
      b.append(c, n);
      b.addEventListener('click', () => this.onPick(i));
      frag.append(b);
      this.items.push(b);
      canvases.push(c);
    });
    this.el.append(frag);
    this.lazy.attach(this.items, canvases, sizes);
    this.setCurrent(0);
  }

  clear(): void {
    this.lazy.clear();
    this.el.replaceChildren();
    this.items = [];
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
    this.lazy.invalidate(pages);
  }
}
