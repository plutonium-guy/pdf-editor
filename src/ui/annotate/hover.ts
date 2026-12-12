/**
 * Hovering an edit (annotation) on the Annotate or Sign tab outlines it and shows a bin
 * button that deletes it, whatever tool is active. In Select mode (and the Text box tool,
 * which hands presses on an existing edit to Select) the cursor shows it can be moved.
 */
import { KIND_LABEL, type AnnotStore } from '../../edit/annotations';
import type { AnnotInfo, Point, Rect } from '../../engine/protocol';
import { icon } from '../icons';
import type { Viewer } from '../viewer';
import type { AnnotateTools } from './tools';
import type { Selection } from './selection';

const HIT_SLOP = 3;

/** Topmost annotation of `items` whose rect (plus slop) contains `p`. */
export function topmostAt(items: AnnotInfo[], p: Point): AnnotInfo | undefined {
  const inside = (r: Rect) => p[0] >= r[0] - HIT_SLOP && p[0] <= r[0] + r[2] + HIT_SLOP && p[1] >= r[1] - HIT_SLOP && p[1] <= r[1] + r[3] + HIT_SLOP;
  for (let i = items.length - 1; i >= 0; i--) if (inside(items[i].rect)) return items[i];
  return undefined;
}

/** A bin button that deletes annotation `a` (used on hover and on the selection box). */
export function binButton(a: AnnotInfo, onDelete: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'annot-bin';
  const label = `Delete ${KIND_LABEL[a.kind]}`;
  b.setAttribute('aria-label', label);
  b.title = label;
  b.innerHTML = icon('trash', 15);
  // Keep the press away from the drawing / selection layers underneath.
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onDelete();
  });
  return b;
}

export function placeRect(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}

export class HoverLayer {
  private box: HTMLElement | null = null;
  private id: string | null = null;

  constructor(
    private viewer: Viewer,
    private store: () => AnnotStore | null,
    private tools: AnnotateTools,
    private selection: Selection,
    private active: () => boolean,
  ) {
    const el = viewer.el;
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerleave', () => this.hide());
    el.addEventListener('pointerdown', (e) => {
      if (!this.box?.contains(e.target as Node)) this.hide();
    });
    selection.onChange(() => this.hide());
    tools.onChange(() => this.hide());
  }

  /** Under the pointer: the annotation to hover (none while a button is held or on touch). */
  private target(e: PointerEvent): { page: number; a: AnnotInfo } | null {
    const store = this.store();
    if (!store || !this.active() || e.buttons !== 0 || e.pointerType === 'touch') return null;
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    if (!slot) return null;
    const page = Number(slot.dataset.page);
    const items = store.cached(page);
    if (!items) {
      void store.list(page);
      return null;
    }
    const a = topmostAt(items, this.viewer.clientToPage(page, e.clientX, e.clientY));
    return a ? { page, a } : null;
  }

  private move(e: PointerEvent): void {
    if (this.box?.contains(e.target as Node)) return; // on the bin itself
    const t = this.target(e);
    const movable = !!t && (this.tools.tool === 'select' || this.tools.tool === 'text');
    this.viewer.el.dataset.hoverMove = String(movable);
    if (!t || t.a.id === this.selection.selected) return this.hide(false);
    if (t.a.id === this.id) return;
    this.show(t.page, t.a);
  }

  private show(page: number, a: AnnotInfo): void {
    this.hide(false);
    const box = document.createElement('div');
    box.className = 'annot-hover';
    placeRect(box, a.rect);
    box.append(binButton(a, () => {
      this.hide();
      void this.store()?.remove(a.id);
    }));
    this.viewer.overlay(page).append(box);
    this.box = box;
    this.id = a.id;
  }

  hide(resetCursor = true): void {
    this.box?.remove();
    this.box = null;
    this.id = null;
    if (resetCursor) this.viewer.el.dataset.hoverMove = 'false';
  }
}
