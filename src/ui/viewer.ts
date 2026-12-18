import { RenderScheduler } from '../engine/scheduler';
import { clientToDisplay, displayToClient, type PageFrame } from './view-geom';

export type ZoomMode = number | 'fit-width' | 'fit-page' | 'auto';
export type Layout = 'single' | 'continuous' | 'two-up';
export type Rect = [number, number, number, number];

/** CSS pixels per PDF point at 100% zoom (100% = physical size at 96 DPI). */
export const PX_PER_PT = 96 / 72;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 8;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const PAD = 24;
const GAP = 16;
/** Largest bitmap we ask for per page (pixels); beyond this the canvas is CSS-stretched. */
const MAX_PIXELS = 16_000_000;

type Events = { pageChange: number; zoomChange: number; layoutChange: Layout };

/**
 * In-flight render bookkeeping per page. Each request gets a token, so a cancelled render that
 * settles late cannot clear the marker of a newer request for the same page.
 */
export class PendingRenders {
  private tokens = new Map<number, number>();
  private next = 1;
  begin(page: number): number {
    const t = this.next++;
    this.tokens.set(page, t);
    return t;
  }
  has(page: number): boolean {
    return this.tokens.has(page);
  }
  drop(page: number): void {
    this.tokens.delete(page);
  }
  /** Clears the marker only if `token` is still the page's latest request. */
  finish(page: number, token: number): void {
    if (this.tokens.get(page) === token) this.tokens.delete(page);
  }
  pages(): number[] {
    return [...this.tokens.keys()];
  }
  clear(): void {
    this.tokens.clear();
  }
}

/**
 * Continuous / single / two-up page view. Page boxes are sized from page sizes up front so the
 * scrollbar is right before anything renders; only visible pages ± 1 (± 2 ahead while scrolling) hold bitmaps.
 */
export class Viewer {
  readonly el: HTMLElement;
  private pagesEl: HTMLElement;
  private slots: HTMLElement[] = [];
  private inners: HTMLElement[] = [];
  private canvases: HTMLCanvasElement[] = [];
  private sizes: [number, number][] = [];
  private renderedScale: number[] = [];
  private pending = new PendingRenders();
  private scheduler: RenderScheduler;
  private mode: ZoomMode = 'auto';
  private zoom = 1;
  private layout: Layout = 'continuous';
  private rotation = 0;
  private current = 0;
  private scrollRaf = 0;
  private renderTimer = 0;
  private listeners: { [K in keyof Events]?: ((v: Events[K]) => void)[] } = {};

  constructor(container: HTMLElement, render: (index: number, scale: number) => Promise<ImageBitmap>) {
    this.scheduler = new RenderScheduler(render);
    this.el = document.createElement('div');
    this.el.className = 'viewer';
    this.el.tabIndex = 0;
    this.el.setAttribute('aria-label', 'Pages');
    this.pagesEl = document.createElement('div');
    this.pagesEl.className = 'pages';
    this.el.append(this.pagesEl);
    container.append(this.el);
    this.el.addEventListener('scroll', () => {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = requestAnimationFrame(() => this.onScroll());
    });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    new ResizeObserver(() => {
      if (typeof this.mode !== 'number' && this.sizes.length) this.applyZoom(this.mode);
      else this.scheduleRender();
    }).observe(this.el);
  }

  on<K extends keyof Events>(ev: K, cb: (v: Events[K]) => void): void {
    ((this.listeners[ev] ??= []) as ((v: Events[K]) => void)[]).push(cb);
  }

  private emit<K extends keyof Events>(ev: K, v: Events[K]): void {
    (this.listeners[ev] as ((v: Events[K]) => void)[] | undefined)?.forEach((l) => l(v));
  }

  /** Shows a newly opened document. */
  load(sizes: [number, number][]): void {
    this.clear();
    this.sizes = sizes;
    this.renderedScale = sizes.map(() => 0);
    this.rotation = 0;
    this.current = 0;
    const frag = document.createDocumentFragment();
    sizes.forEach((_, i) => {
      const slot = document.createElement('div');
      slot.className = 'page-slot';
      slot.dataset.page = String(i);
      const inner = document.createElement('div');
      inner.className = 'page-inner';
      const canvas = document.createElement('canvas');
      canvas.dataset.testid = `page-${i}`;
      canvas.width = 0;
      canvas.height = 0;
      const overlay = document.createElement('div');
      overlay.className = 'page-overlay';
      inner.append(canvas, overlay);
      slot.append(inner);
      frag.append(slot);
      this.slots.push(slot);
      this.inners.push(inner);
      this.canvases.push(canvas);
    });
    this.pagesEl.append(frag);
    this.applyLayoutClass();
    this.applyZoom(this.mode);
    this.el.scrollTop = 0;
    this.emit('pageChange', 0);
  }

  clear(): void {
    this.scheduler.cancelAllExcept(new Set());
    this.pagesEl.replaceChildren();
    this.slots = [];
    this.inners = [];
    this.canvases = [];
    this.sizes = [];
    this.pending.clear();
  }

  get pageCount(): number {
    return this.sizes.length;
  }

  currentPage(): number {
    return this.current;
  }

  get zoomLevel(): number {
    return this.zoom;
  }

  get zoomMode(): ZoomMode {
    return this.mode;
  }

  get layoutMode(): Layout {
    return this.layout;
  }

  goTo(page: number): void {
    if (!this.sizes.length) return;
    const p = Math.max(0, Math.min(this.sizes.length - 1, Math.round(page)));
    if (this.layout === 'single') {
      this.setCurrent(p);
      this.applyLayoutClass();
      this.el.scrollTop = 0;
    } else {
      this.el.scrollTop = this.slots[p].offsetTop - PAD / 2;
      this.setCurrent(p);
    }
    this.scheduleRender(0);
  }

  setZoom(z: ZoomMode): void {
    this.applyZoom(z);
  }

  zoomIn(): void {
    const next = ZOOM_STEPS.find((s) => s > this.zoom + 1e-3) ?? ZOOM_MAX;
    this.applyZoom(next);
  }

  zoomOut(): void {
    const prev = [...ZOOM_STEPS].reverse().find((s) => s < this.zoom - 1e-3) ?? ZOOM_MIN;
    this.applyZoom(prev);
  }

  setLayout(l: Layout): void {
    if (l === this.layout) return;
    const page = this.current;
    this.layout = l;
    this.applyLayoutClass();
    this.applyZoom(this.mode);
    this.goTo(page);
    this.emit('layoutChange', l);
  }

  rotateView(deg: 90 | -90): void {
    this.rotation = (this.rotation + deg + 360) % 360;
    const page = this.current;
    this.applyZoom(this.mode);
    this.goTo(page);
  }

  /** Per-page layer in unrotated display space; children may use `calc(var(--s) * <pt>px)`. */
  overlay(page: number): HTMLElement {
    return this.inners[page].querySelector('.page-overlay')!;
  }

  /** Client-space box of a display-space rect ([x, y, w, h] in points) on `page`. */
  pageToClient(page: number, rect: Rect): DOMRect {
    const f = this.frame(page);
    const pts = [
      displayToClient(f, [rect[0], rect[1]]),
      displayToClient(f, [rect[0] + rect[2], rect[1] + rect[3]]),
    ];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return new DOMRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  }

  /** Display-space point (points) on `page` under a client position. */
  clientToPage(page: number, clientX: number, clientY: number): [number, number] {
    return clientToDisplay(this.frame(page), clientX, clientY);
  }

  /** Page size in display points. */
  pageSize(page: number): [number, number] {
    return this.sizes[page];
  }

  private frame(page: number): PageFrame {
    const box = this.slots[page].getBoundingClientRect();
    return {
      center: [box.left + box.width / 2, box.top + box.height / 2],
      size: this.sizes[page],
      scale: this.zoom * PX_PER_PT,
      rotation: this.rotation,
    };
  }

  // ---------- internals ----------

  private displaySize(i: number): [number, number] {
    const [w, h] = this.sizes[i];
    return this.rotation % 180 ? [h, w] : [w, h];
  }

  private fitZoom(kind: 'width' | 'page'): number {
    const cols = this.layout === 'two-up' ? 2 : 1;
    const availW = (this.el.clientWidth - 2 * PAD - (cols - 1) * GAP) / cols;
    const availH = this.el.clientHeight - 2 * PAD;
    const idx = this.layout === 'single' || kind === 'page' ? [this.current] : this.sizes.map((_, i) => i);
    const maxW = Math.max(...idx.map((i) => this.displaySize(i)[0]));
    const maxH = Math.max(...idx.map((i) => this.displaySize(i)[1]));
    const zw = availW / (maxW * PX_PER_PT);
    return kind === 'width' ? zw : Math.min(zw, availH / (maxH * PX_PER_PT));
  }

  private applyZoom(mode: ZoomMode): void {
    this.mode = mode;
    if (!this.sizes.length) return;
    let z: number;
    if (typeof mode === 'number') z = mode;
    else if (mode === 'fit-width') z = this.fitZoom('width');
    else if (mode === 'fit-page') z = this.fitZoom('page');
    else z = Math.min(1, this.fitZoom('width'));
    z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));

    // Keep the same spot of the current page under the top of the viewport.
    const anchor = this.slots[this.current];
    const frac = anchor && anchor.offsetHeight ? (this.el.scrollTop - anchor.offsetTop) / anchor.offsetHeight : 0;

    this.zoom = z;
    const s = z * PX_PER_PT;
    this.pagesEl.style.setProperty('--pad', `${PAD}px`);
    this.pagesEl.style.setProperty('--gap', `${GAP}px`);
    this.sizes.forEach(([w, h], i) => {
      const [dw, dh] = this.displaySize(i);
      const slot = this.slots[i];
      slot.style.width = `${dw * s}px`;
      slot.style.height = `${dh * s}px`;
      const inner = this.inners[i];
      inner.style.width = `${w * s}px`;
      inner.style.height = `${h * s}px`;
      inner.style.transform = `translate(-50%, -50%) rotate(${this.rotation}deg)`;
      inner.style.setProperty('--s', String(s));
    });
    if (anchor && this.layout !== 'single') this.el.scrollTop = anchor.offsetTop + frac * anchor.offsetHeight;
    this.emit('zoomChange', z);
    this.scheduleRender();
  }

  private applyLayoutClass(): void {
    this.pagesEl.dataset.layout = this.layout;
    this.slots.forEach((s, i) => (s.hidden = this.layout === 'single' && i !== this.current));
  }

  private setCurrent(p: number): void {
    if (p === this.current) return;
    this.current = p;
    this.emit('pageChange', p);
  }

  private onScroll(): void {
    if (this.layout !== 'single' && this.slots.length) {
      const probe = this.el.scrollTop + this.el.clientHeight * 0.5;
      let lo = 0;
      let hi = this.slots.length - 1;
      // Slots are in document order, so binary-search the first one whose bottom passes the probe.
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const sl = this.slots[mid];
        if (sl.offsetTop + sl.offsetHeight < probe) lo = mid + 1;
        else hi = mid;
      }
      this.setCurrent(lo);
    }
    this.scheduleRender(0);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.target !== this.el || e.defaultPrevented) return;
    const next = () => this.goTo(this.current + (this.layout === 'two-up' ? 2 : 1));
    const prev = () => this.goTo(this.current - (this.layout === 'two-up' ? 2 : 1));
    const single = this.layout === 'single';
    if (e.key === 'ArrowRight' || (single && (e.key === 'PageDown' || e.key === 'ArrowDown' || e.key === ' '))) next();
    else if (e.key === 'ArrowLeft' || (single && (e.key === 'PageUp' || e.key === 'ArrowUp'))) prev();
    else if (e.key === 'Home') this.goTo(0);
    else if (e.key === 'End') this.goTo(this.sizes.length - 1);
    else return;
    e.preventDefault();
  }

  private lastScrollTop = 0;

  private scheduleRender(delay = 120): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => this.renderVisible(), delay);
  }

  private visibleRange(): [number, number] {
    if (this.layout === 'single') return [this.current, this.current];
    const top = this.el.scrollTop;
    const bottom = top + this.el.clientHeight;
    let first = -1;
    let last = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      const t = s.offsetTop;
      if (t > bottom) break;
      if (t + s.offsetHeight >= top) {
        if (first < 0) first = i;
        last = i;
      }
    }
    if (first < 0) return [this.current, this.current];
    return [first, last];
  }

  private renderScale(i: number): number {
    const [w, h] = this.sizes[i];
    let scale = this.zoom * PX_PER_PT * (window.devicePixelRatio || 1);
    const px = w * scale * h * scale;
    if (px > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / px);
    return Math.round(scale * 1000) / 1000;
  }

  private renderVisible(): void {
    if (!this.sizes.length) return;
    const [first, last] = this.visibleRange();
    // One page of slack each way, two ahead in the direction of the scroll.
    const top = this.el.scrollTop;
    const down = top >= this.lastScrollTop;
    this.lastScrollTop = top;
    const lo = Math.max(0, first - (down ? 1 : 2));
    const hi = Math.min(this.sizes.length - 1, last + (down ? 2 : 1));
    const want = new Set<number>();
    for (let i = lo; i <= hi; i++) want.add(i);
    this.scheduler.cancelAllExcept(want);
    for (const i of this.pending.pages()) if (!want.has(i)) this.pending.drop(i);

    // Release bitmaps of pages that scrolled away.
    this.renderedScale.forEach((sc, i) => {
      if (sc && !want.has(i)) {
        const c = this.canvases[i];
        c.width = 0;
        c.height = 0;
        delete c.dataset.rendered;
        this.renderedScale[i] = 0;
      }
    });

    for (const i of want) {
      const scale = this.renderScale(i);
      if (this.renderedScale[i] === scale || this.pending.has(i)) continue;
      const token = this.pending.begin(i);
      const priority = Math.abs(i - this.current);
      void this.scheduler.request(i, scale, priority).then((bmp) => {
        this.pending.finish(i, token);
        if (!bmp) return;
        const c = this.canvases[i];
        if (!c || !c.isConnected) {
          bmp.close();
          return;
        }
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        c.dataset.rendered = 'true';
        this.renderedScale[i] = scale;
        // Zoom may have changed while this render was in flight.
        if (this.renderScale(i) !== scale) this.scheduleRender();
      });
    }
  }

  /** Re-renders every page currently shown (after an edit). */
  refresh(pages?: number[]): void {
    (pages ?? this.renderedScale.map((_, i) => i)).forEach((i) => (this.renderedScale[i] = -1));
    this.scheduleRender(0);
  }
}
