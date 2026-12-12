/** Pointer handling for the drawing tools: live SVG previews in the page overlay, then commit. */
import { DEFAULT_FAMILY } from '../../edit/fonts';
import { NON_DRAWING, stampText } from './tools';
import { topmostAt } from './hover';
import type { AnnotStore } from '../../edit/annotations';
import type { Engine } from '../../engine/client';
import type { AnnotData, Point, Rect } from '../../engine/protocol';
import type { Viewer } from '../viewer';
import type { AnnotateTools, ToolId } from './tools';

const SVG = 'http://www.w3.org/2000/svg';
/** Drags smaller than this (points, both axes) create nothing. */
export const MIN_DRAG = 3;
const INK_STEP = 1.5;
const INK_EPSILON = 0.6;
const TEXT_WIDTH = 240;
const STAMP_SIZE: Point = [150, 44];
const NOTE_SIZE = 20;

type Drag = { page: number; tool: ToolId; start: Point; cur: Point; points: Point[]; svg: SVGSVGElement; shift: boolean };

/** Ramer–Douglas–Peucker polyline simplification. */
export function simplify(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points[points.length - 1]];
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(dx, dy);
  let max = 0;
  let idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d = len === 0 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    if (d > max) [max, idx] = [d, i];
  }
  if (max <= epsilon) return [a, b];
  return [...simplify(points.slice(0, idx + 1), epsilon).slice(0, -1), ...simplify(points.slice(idx), epsilon)];
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Normalised rect between two points; `square` makes both sides the longer one. */
function rectBetween(a: Point, b: Point, square: boolean): Rect {
  let [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    [dx, dy] = [Math.sign(dx || 1) * m, Math.sign(dy || 1) * m];
  }
  return [Math.min(a[0], a[0] + dx), Math.min(a[1], a[1] + dy), Math.abs(dx), Math.abs(dy)];
}

/** End point snapped to the nearest 45° from `a`. */
function snap45(a: Point, b: Point): Point {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
}

export class AnnotationLayer {
  private drag: Drag | null = null;
  private editor: HTMLTextAreaElement | null = null;
  /** Markup preview: one text-rects request at a time; the newest pending one wins. */
  private markupBusy = false;
  private markupNext: Drag | null = null;
  /** Called after a tool creates an annotation (selection / properties hook in). */
  onCreated: (id: string, page: number, tool: ToolId) => void = () => {};

  constructor(
    private viewer: Viewer,
    private store: () => AnnotStore | null,
    private tools: AnnotateTools,
    private engine: () => Engine | null,
    private active: () => boolean,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => void this.up(e));
    el.addEventListener('pointercancel', () => this.cancel());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drag) {
        e.preventDefault();
        this.cancel();
      }
    });
    tools.onChange(() => this.syncCursor());
    this.syncCursor();
  }

  /** Re-evaluates whether drawing is active (tab changes). */
  syncCursor(): void {
    const on = this.active() && !NON_DRAWING.has(this.tools.tool);
    this.viewer.el.dataset.drawTool = on ? this.tools.tool : '';
    if (!on) this.cancel();
  }

  private pageAt(e: PointerEvent): number | null {
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    return slot ? Number(slot.dataset.page) : null;
  }

  private point(page: number, e: PointerEvent): Point {
    return this.viewer.clientToPage(page, e.clientX, e.clientY);
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0 || !this.active() || !this.store()) return;
    const tool = this.tools.tool;
    if (NON_DRAWING.has(tool)) return;
    const page = this.pageAt(e);
    if (page === null) return;
    e.preventDefault();
    const p = this.point(page, e);
    if (tool === 'note' || tool === 'stamp') return void this.place(page, tool, p);
    if (tool === 'text') {
      // Pressing an existing text box picks it up (Select handles the press next) instead of
      // starting a new text box on top of it.
      const items = this.store()?.cached(page);
      if (items && topmostAt(items, p)?.kind === 'text') return this.tools.setTool('select');
      return this.openEditor(page, p);
    }
    const [w, h] = this.viewer.pageSize(page);
    const svg = svgEl('svg', { class: 'annot-preview', viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none' });
    this.viewer.overlay(page).append(svg);
    this.drag = { page, tool, start: p, cur: p, points: [p], svg, shift: e.shiftKey };
    this.viewer.el.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const p = this.point(d.page, e);
    d.cur = p;
    d.shift = e.shiftKey;
    if (d.tool === 'ink') {
      const last = d.points[d.points.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= INK_STEP) d.points.push(p);
    }
    this.preview(d);
  }

  private end(d: Drag): Point {
    return (d.tool === 'line' || d.tool === 'arrow') && d.shift ? snap45(d.start, d.cur) : d.cur;
  }

  private preview(d: Drag): void {
    const { color, width } = this.tools.style;
    const stroke = { stroke: color, 'stroke-width': width, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    if (d.tool === 'highlight' || d.tool === 'underline' || d.tool === 'strikeout') return this.previewMarkup(d);
    let shape: SVGElement;
    if (d.tool === 'ink') {
      shape = svgEl('polyline', { ...stroke, points: d.points.map((p) => p.join(',')).join(' ') });
    } else if (d.tool === 'whiteout') {
      const [x, y, w, h] = rectBetween(d.start, d.cur, d.shift);
      shape = svgEl('rect', { x, y, width: w, height: h, fill: '#ffffff', stroke: '#9aa0ad', 'stroke-width': 0.75, 'stroke-dasharray': '3 2' });
    } else if (d.tool === 'rect' || d.tool === 'ellipse') {
      const [x, y, w, h] = rectBetween(d.start, d.cur, d.shift);
      shape = d.tool === 'rect'
        ? svgEl('rect', { ...stroke, x, y, width: w, height: h })
        : svgEl('ellipse', { ...stroke, cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 });
    } else {
      const e = this.end(d);
      shape = svgEl('line', { ...stroke, x1: d.start[0], y1: d.start[1], x2: e[0], y2: e[1] });
    }
    d.svg.replaceChildren(shape);
  }

  private previewMarkup(d: Drag): void {
    if (this.markupBusy) {
      this.markupNext = d;
      return;
    }
    const engine = this.engine();
    if (!engine) return;
    this.markupBusy = true;
    const { start, cur } = d;
    engine
      .textRectsBetween(d.page, start, cur)
      .then((rects) => {
        if (this.drag !== d) return;
        const { color } = this.tools.style;
        d.svg.replaceChildren(...rects.map(([x, y, w, h]) => svgEl('rect', { x, y, width: w, height: h, fill: color, 'fill-opacity': 0.35 })));
      })
      .catch(() => {})
      .finally(() => {
        this.markupBusy = false;
        const next = this.markupNext;
        this.markupNext = null;
        if (next && this.drag === next) this.previewMarkup(next);
      });
  }

  private cancel(): void {
    this.drag?.svg.remove();
    this.drag = null;
    this.markupNext = null;
  }

  private base(kind: AnnotData['kind']): AnnotData {
    const s = this.tools.style;
    const textual = kind === 'text' || kind === 'stamp';
    return {
      kind, rect: null, rects: [], paths: [], color: s.color, opacity: s.opacity, width: s.width, fill: s.fill, text: null, fontSize: null,
      // New text is set in an embedded font, so it looks the same in every reader.
      ...(textual ? { fontFamily: DEFAULT_FAMILY } : {}),
    };
  }

  private async up(e: PointerEvent): Promise<void> {
    const d = this.drag;
    if (!d) return;
    this.move(e);
    this.drag = null;
    d.svg.remove();
    const store = this.store();
    if (!store) return;
    const [dx, dy] = [Math.abs(d.cur[0] - d.start[0]), Math.abs(d.cur[1] - d.start[1])];
    let data: AnnotData | null = null;
    if (d.tool === 'highlight' || d.tool === 'underline' || d.tool === 'strikeout') {
      const rects = await this.engine()?.textRectsBetween(d.page, d.start, d.cur).catch(() => []);
      if (rects?.length && (dx >= MIN_DRAG || dy >= MIN_DRAG)) data = { ...this.base(d.tool), rects };
    } else if (d.tool === 'ink') {
      const xs = d.points.map((p) => p[0]);
      const ys = d.points.map((p) => p[1]);
      const big = Math.max(...xs) - Math.min(...xs) >= MIN_DRAG || Math.max(...ys) - Math.min(...ys) >= MIN_DRAG;
      if (big) data = { ...this.base('ink'), paths: [simplify(d.points, INK_EPSILON)] };
    } else if (dx >= MIN_DRAG || dy >= MIN_DRAG) {
      if (d.tool === 'whiteout') {
        // A white, borderless box: covers content (it doesn't remove it — that's Redact).
        const r = rectBetween(d.start, d.cur, d.shift);
        data = { ...this.base('rect'), rect: r, color: '#ffffff', fill: '#ffffff', opacity: 1, width: 0.1 };
      } else if (d.tool === 'rect' || d.tool === 'ellipse') {
        const r = rectBetween(d.start, d.cur, d.shift);
        data = { ...this.base(d.tool), rect: r };
      } else if (d.tool === 'line' || d.tool === 'arrow') {
        data = { ...this.base(d.tool), paths: [[d.start, this.end(d)]] };
      }
    }
    if (data) await this.commit(d.page, d.tool, data);
  }

  private async commit(page: number, tool: ToolId, data: AnnotData): Promise<void> {
    const store = this.store();
    if (!store) return;
    const id = await store.create(page, data);
    if (tool === 'note' || tool === 'stamp' || tool === 'text') this.tools.setTool('select');
    this.onCreated(id, page, tool);
  }

  private async place(page: number, tool: 'note' | 'stamp', p: Point): Promise<void> {
    const text = stampText(this.tools.stamp);
    const [w, h] = tool === 'note' ? [NOTE_SIZE, NOTE_SIZE] : text.includes('\n') ? [STAMP_SIZE[0] + 20, STAMP_SIZE[1] + 10] : STAMP_SIZE;
    const rect: Rect = [p[0] - w / 2, p[1] - h / 2, w, h];
    const data: AnnotData = tool === 'note'
      ? { ...this.base('note'), rect, text: '', color: '#ffd400' }
      : { ...this.base('stamp'), rect, text, color: this.tools.stamp.color };
    await this.commit(page, tool, data);
  }

  private openEditor(page: number, p: Point): void {
    this.closeEditor();
    const { fontSize, color } = this.tools.style;
    const ta = document.createElement('textarea');
    ta.className = 'text-editor';
    ta.setAttribute('aria-label', 'Text box');
    ta.rows = 1;
    ta.style.left = `calc(${p[0]} * var(--s) * 1px)`;
    ta.style.top = `calc(${p[1]} * var(--s) * 1px)`;
    ta.style.width = `calc(${TEXT_WIDTH} * var(--s) * 1px)`;
    ta.style.fontSize = `calc(${fontSize} * var(--s) * 1px)`;
    ta.style.color = color;
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      const text = ta.value.replace(/\s+$/, '');
      this.closeEditor();
      if (!commit || !text) return;
      const lines = text.split('\n');
      const width = Math.max(20, ...lines.map((l) => measure(l, fontSize))) + 8;
      const rect: Rect = [p[0], p[1], width, lines.length * fontSize * 1.2 + 4];
      void this.commit(page, 'text', { ...this.base('text'), rect, text, color, fontSize });
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
      e.stopPropagation();
    });
    ta.addEventListener('input', () => {
      ta.rows = Math.max(1, ta.value.split('\n').length);
    });
    ta.addEventListener('blur', () => finish(true));
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.viewer.overlay(page).append(ta);
    this.editor = ta;
    requestAnimationFrame(() => ta.focus());
  }

  private closeEditor(): void {
    const ta = this.editor;
    this.editor = null;
    ta?.remove();
  }
}

let ctx: CanvasRenderingContext2D | null = null;
/** Width in points of `text` in Helvetica at `size` (what the engine draws). */
function measure(text: string, size: number): number {
  ctx ??= document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * size * 0.55;
  ctx.font = `${size}px Helvetica, Arial, sans-serif`;
  return ctx.measureText(text).width;
}
