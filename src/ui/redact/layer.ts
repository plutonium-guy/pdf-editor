/**
 * Redaction marks on the page: drag to mark an area or text (Redact tab), and every mark drawn
 * as a red, hatched box in every tab.
 */
import type { Engine } from '../../engine/client';
import type { Point, Rect } from '../../engine/protocol';
import type { RedactionMarks } from '../../edit/redactions';
import type { Viewer } from '../viewer';
import type { RedactTools } from './tools';

/** Smallest area mark, in points (like annotation shapes). */
const MIN_DRAG = 3;
/** Text marks are padded so glyph edges are covered. */
const TEXT_PAD = 1;

interface Drag {
  page: number;
  mode: 'area' | 'text';
  start: Point;
  cur: Point;
  preview: HTMLElement;
  rects: Rect[];
}

const box = (a: Point, b: Point): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
const pad = (r: Rect, p: number): Rect => [r[0] - p, r[1] - p, r[2] + 2 * p, r[3] + 2 * p];

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}

export class RedactLayer {
  private drag: Drag | null = null;
  private textBusy = false;

  constructor(
    private viewer: Viewer,
    private marks: () => RedactionMarks | null,
    private tools: RedactTools,
    private engine: () => Engine | null,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', () => void this.up());
    el.addEventListener('pointercancel', () => this.cancel());
    tools.onChange(() => this.syncCursor());
  }

  syncCursor(): void {
    this.viewer.el.dataset.redact = this.tools.active && this.tools.mode ? this.tools.mode : '';
    if (!this.tools.active) this.cancel();
  }

  /** Redraws every mark (marks changed, or pages were rebuilt). */
  draw(): void {
    for (const el of this.viewer.el.querySelectorAll('.redact-layer')) el.remove();
    const m = this.marks();
    if (!m) return;
    for (const mark of m.list()) {
      if (mark.page >= this.viewer.pageCount) continue;
      let layer = this.viewer.overlay(mark.page).querySelector<HTMLElement>('.redact-layer');
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'redact-layer';
        this.viewer.overlay(mark.page).append(layer);
      }
      for (const r of mark.rects) {
        const d = document.createElement('div');
        d.className = 'redact-mark';
        d.dataset.id = mark.id;
        place(d, r);
        layer.append(d);
      }
    }
  }

  /** Briefly highlights a mark's boxes (review list "reveal"). */
  flash(id: string): void {
    for (const el of this.viewer.el.querySelectorAll<HTMLElement>(`.redact-mark[data-id="${id}"]`)) {
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  }

  private down(e: PointerEvent): void {
    const mode = this.tools.mode;
    if (e.button !== 0 || !this.tools.active || !mode || !this.marks()) return;
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    if (!slot) return;
    e.preventDefault();
    const page = Number(slot.dataset.page);
    const p = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const preview = document.createElement('div');
    preview.className = 'redact-preview';
    this.viewer.overlay(page).append(preview);
    this.drag = { page, mode, start: p, cur: p, preview, rects: [] };
    this.viewer.el.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    d.cur = this.viewer.clientToPage(d.page, e.clientX, e.clientY);
    if (d.mode === 'area') place(d.preview, box(d.start, d.cur));
    else void this.previewText(d);
  }

  private async textRects(d: Drag): Promise<Rect[]> {
    const e = this.engine();
    if (!e) return [];
    return (await e.textRectsBetween(d.page, d.start, d.cur)).map((r) => pad(r, TEXT_PAD));
  }

  private async previewText(d: Drag): Promise<void> {
    if (this.textBusy) return;
    this.textBusy = true;
    try {
      const rects = await this.textRects(d);
      if (this.drag !== d) return;
      d.rects = rects;
      d.preview.replaceChildren();
      d.preview.className = 'redact-preview-text';
      for (const r of rects) {
        const el = document.createElement('div');
        el.className = 'redact-preview';
        place(el, r);
        d.preview.append(el);
      }
    } finally {
      this.textBusy = false;
    }
  }

  private async up(): Promise<void> {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.preview.remove();
    const m = this.marks();
    if (!m) return;
    if (d.mode === 'area') {
      const r = box(d.start, d.cur);
      if (r[2] >= MIN_DRAG && r[3] >= MIN_DRAG) await m.add(d.page, [r], 'area');
    } else {
      const rects = await this.textRects(d);
      if (rects.length) await m.add(d.page, rects, 'text');
    }
  }

  private cancel(): void {
    this.drag?.preview.remove();
    this.drag = null;
  }
}
