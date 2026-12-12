/** Select tool: hit test, selection box with handles, move / resize / nudge / delete. */
import type { AnnotStore } from '../../edit/annotations';
import type { AnnotInfo, Point, Rect } from '../../engine/protocol';
import type { Viewer } from '../viewer';
import { isTyping, type AnnotateTools } from './tools';
import { binButton, topmostAt } from './hover';

const HIT_SLOP = 3;
const MIN_SIZE = 6;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = (typeof HANDLES)[number];

const MARKUP = new Set(['highlight', 'underline', 'strikeout']);

export class Selection {
  selected: string | null = null;
  private listeners: ((id: string | null) => void)[] = [];

  select(id: string | null): void {
    if (id === this.selected) return;
    this.selected = id;
    this.listeners.forEach((l) => l(id));
  }

  onChange(cb: (id: string | null) => void): void {
    this.listeners.push(cb);
  }
}

/** New rect for dragging `handle` (or the body when null) by (dx, dy). */
export function dragRect(r: Rect, handle: Handle | null, dx: number, dy: number): Rect {
  if (!handle) return [r[0] + dx, r[1] + dy, r[2], r[3]];
  let [l, t, rt, b] = [r[0], r[1], r[0] + r[2], r[1] + r[3]];
  if (handle.includes('w')) l = Math.min(l + dx, rt - MIN_SIZE);
  if (handle.includes('e')) rt = Math.max(rt + dx, l + MIN_SIZE);
  if (handle.includes('n')) t = Math.min(t + dy, b - MIN_SIZE);
  if (handle.includes('s')) b = Math.max(b + dy, t + MIN_SIZE);
  return [l, t, rt - l, b - t];
}

type Gesture = { id: string; page: number; start: Point; rect: Rect; handle: Handle | null; next: Rect };

export class SelectionLayer {
  private box: HTMLElement | null = null;
  private gesture: Gesture | null = null;
  /** Nudges apply one after another, each from the rect the previous one produced. */
  private nudges: Promise<unknown> = Promise.resolve();

  constructor(
    private viewer: Viewer,
    private store: () => AnnotStore | null,
    private tools: AnnotateTools,
    private selection: Selection,
    private active: () => boolean,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => void this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => void this.up(e));
    // A cancelled press (the browser took it for scrolling) leaves nothing behind.
    el.addEventListener('pointercancel', () => {
      if (!this.gesture) return;
      this.gesture = null;
      this.draw();
    });
    // Capture phase: runs before the viewer's own arrow-key paging.
    window.addEventListener('keydown', (e) => this.key(e), true);
    selection.onChange(() => this.draw());
    tools.onChange((t) => t !== 'select' && selection.select(null));
  }

  private enabled(): boolean {
    return this.active() && this.tools.tool === 'select' && !!this.store();
  }

  /** Redraws the selection box (after selection or annotation changes). */
  draw(): void {
    this.box?.remove();
    this.box = null;
    const id = this.selection.selected;
    const a = id ? this.store()?.find(id) : undefined;
    if (id && !a) return this.selection.select(null);
    if (!a) return;
    const box = document.createElement('div');
    box.className = 'annot-selection';
    box.dataset.id = a.id;
    if (!MARKUP.has(a.kind)) {
      for (const h of HANDLES) {
        const d = document.createElement('div');
        d.className = 'handle';
        d.dataset.handle = h;
        box.append(d);
      }
    }
    box.append(binButton(a, () => {
      this.selection.select(null);
      void this.store()?.remove(a.id);
    }));
    this.place(box, a.rect);
    this.viewer.overlay(a.page).append(box);
    this.box = box;
  }

  private place(box: HTMLElement, [x, y, w, h]: Rect): void {
    box.style.left = `calc(${x} * var(--s) * 1px)`;
    box.style.top = `calc(${y} * var(--s) * 1px)`;
    box.style.width = `calc(${w} * var(--s) * 1px)`;
    box.style.height = `calc(${h} * var(--s) * 1px)`;
  }

  private async hit(page: number, p: Point): Promise<AnnotInfo | undefined> {
    // From the cache when possible, so the gesture starts before the pointer can be released.
    const items = this.store()?.cached(page) ?? (await this.store()?.list(page)) ?? [];
    const inside = (r: Rect) =>
      p[0] >= r[0] - HIT_SLOP && p[0] <= r[0] + r[2] + HIT_SLOP && p[1] >= r[1] - HIT_SLOP && p[1] <= r[1] + r[3] + HIT_SLOP;
    return [...items].reverse().find((a) => inside(a.rect));
  }

  private async down(e: PointerEvent): Promise<void> {
    if (e.button !== 0 || !this.enabled()) return;
    const target = e.target as HTMLElement;
    const slot = target.closest?.('.page-slot') as HTMLElement | null;
    if (!slot) return;
    const page = Number(slot.dataset.page);
    e.preventDefault();
    this.viewer.el.focus({ preventScroll: true });
    this.viewer.el.setPointerCapture(e.pointerId);
    const p = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const handle = (target.closest('.handle') as HTMLElement | null)?.dataset.handle as Handle | undefined;
    let a: AnnotInfo | undefined;
    const cached = this.store()?.cached(page);
    if (handle && this.selection.selected) a = this.store()?.find(this.selection.selected);
    else a = cached ? topmostAt(cached, p) : await this.hit(page, p);
    if (!a) {
      this.selection.select(null);
      return;
    }
    this.selection.select(a.id);
    const movable = !MARKUP.has(a.kind);
    if (movable) this.gesture = { id: a.id, page: a.page, start: p, rect: a.rect, handle: handle ?? null, next: a.rect };
  }

  private move(e: PointerEvent): void {
    const g = this.gesture;
    if (!g || !this.box) return;
    if (e.buttons === 0) {
      // The release was missed (it came before the press was handled): drop the gesture.
      this.gesture = null;
      return this.draw();
    }
    const p = this.viewer.clientToPage(g.page, e.clientX, e.clientY);
    g.next = dragRect(g.rect, g.handle, p[0] - g.start[0], p[1] - g.start[1]);
    this.place(this.box, g.next);
  }

  private async up(e: PointerEvent): Promise<void> {
    const g = this.gesture;
    if (!g) return;
    this.move(e);
    this.gesture = null;
    const moved = g.next.some((v, i) => Math.abs(v - g.rect[i]) > 0.5);
    if (moved) await this.store()?.move(g.id, g.next);
    else this.draw();
  }

  private key(e: KeyboardEvent): void {
    const id = this.selection.selected;
    if (!id || !this.active() || isTyping(e.target) || e.metaKey || e.ctrlKey) return;
    const store = this.store();
    const a = store?.find(id);
    if (!store || !a) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.selection.select(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.selection.select(null);
      void store.remove(id);
    } else if (e.key.startsWith('Arrow') && !MARKUP.has(a.kind)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0];
      this.nudges = this.nudges.then(() => {
        const cur = store.find(id);
        return cur && store.move(id, dragRect(cur.rect, null, dx, dy));
      }).catch(() => {});
    }
  }
}
