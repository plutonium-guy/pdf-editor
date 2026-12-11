/**
 * Pages tab grid: every page as a lazily rendered thumbnail. Click / shift / ⌘ selection,
 * keyboard (arrows, Space, ⌘A, Delete), and drag-and-drop reordering of the selection.
 */
import { LazyThumbs, fitIn } from '../thumbnails';
import { PageSelection, reorder } from './page-selection';

const DRAG_START = 5;

export class PageGrid {
  readonly el: HTMLElement;
  readonly selection = new PageSelection();
  private list: HTMLElement;
  private cells: HTMLElement[] = [];
  private lazy: LazyThumbs;
  private focusIdx = 0;
  private indicator: HTMLElement;
  private reorderCbs: ((order: number[]) => void)[] = [];
  private deleteCbs: (() => void)[] = [];
  private selectCbs: (() => void)[] = [];

  constructor(render: (i: number, s: number) => Promise<ImageBitmap>) {
    this.el = document.createElement('div');
    this.el.className = 'page-grid';
    this.el.hidden = true;
    this.list = document.createElement('div');
    this.list.className = 'page-grid-list';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Pages');
    this.list.setAttribute('aria-multiselectable', 'true');
    this.indicator = document.createElement('div');
    this.indicator.className = 'drop-indicator';
    this.indicator.hidden = true;
    this.el.append(this.list);
    this.lazy = new LazyThumbs(render, { max: 120, fit: fitIn(150, 194), root: this.el, margin: '400px 0px' });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
  }

  onReorder(cb: (order: number[]) => void): void {
    this.reorderCbs.push(cb);
  }
  onDelete(cb: () => void): void {
    this.deleteCbs.push(cb);
  }
  onSelectionChange(cb: () => void): void {
    this.selectCbs.push(cb);
  }

  get count(): number {
    return this.cells.length;
  }

  show(sizes: [number, number][]): void {
    const hadFocus = this.list.contains(document.activeElement);
    this.lazy.clear();
    this.selection.clamp(sizes.length);
    this.focusIdx = Math.min(this.focusIdx, Math.max(0, sizes.length - 1));
    this.list.replaceChildren();
    this.cells = [];
    const canvases: HTMLCanvasElement[] = [];
    sizes.forEach((size, i) => {
      const cell = document.createElement('div');
      cell.className = 'page-cell';
      cell.setAttribute('role', 'option');
      cell.setAttribute('aria-label', `Page ${i + 1}`);
      cell.dataset.page = String(i);
      const frame = document.createElement('div');
      frame.className = 'page-cell-frame';
      const c = document.createElement('canvas');
      this.lazy.styleCanvas(c, size);
      frame.append(c);
      const n = document.createElement('span');
      n.className = 'page-cell-num';
      n.textContent = String(i + 1);
      cell.append(frame, n);
      cell.addEventListener('pointerdown', (e) => this.onPointerDown(e, i));
      this.list.append(cell);
      this.cells.push(cell);
      canvases.push(c);
    });
    this.list.append(this.indicator);
    this.el.hidden = false;
    this.lazy.attach(this.cells, canvases, sizes);
    this.renderSelection();
    // Rebuilding the cells drops focus; keep keyboard users in the grid.
    if (hadFocus) this.cells[this.focusIdx]?.focus({ preventScroll: true });
  }

  hide(): void {
    this.lazy.clear();
    this.list.replaceChildren();
    this.cells = [];
    this.el.hidden = true;
  }

  invalidate(pages?: number[]): void {
    this.lazy.invalidate(pages);
  }

  setSelection(pages: number[]): void {
    this.selection.clear();
    for (const p of pages) this.selection.click(p, { shift: false, meta: true });
    if (pages.length) this.focusIdx = pages[0];
    this.renderSelection();
    if (this.list.contains(document.activeElement)) this.cells[this.focusIdx]?.focus({ preventScroll: true });
  }

  private renderSelection(): void {
    this.cells.forEach((c, i) => {
      c.setAttribute('aria-selected', String(this.selection.selected.has(i)));
      c.tabIndex = i === this.focusIdx ? 0 : -1;
    });
    this.selectCbs.forEach((cb) => cb());
  }

  private focusCell(i: number): void {
    if (!this.cells.length) return;
    this.focusIdx = Math.max(0, Math.min(this.cells.length - 1, i));
    this.cells.forEach((c, k) => (c.tabIndex = k === this.focusIdx ? 0 : -1));
    this.cells[this.focusIdx].focus();
    this.cells[this.focusIdx].scrollIntoView({ block: 'nearest' });
  }

  private columns(): number {
    if (!this.cells.length) return 1;
    const top = this.cells[0].offsetTop;
    const n = this.cells.findIndex((c) => c.offsetTop !== top);
    return n < 0 ? this.cells.length : n;
  }

  private onKey(e: KeyboardEvent): void {
    const meta = e.metaKey || e.ctrlKey;
    const cols = this.columns();
    const move: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
    if (e.key in move) {
      const next = Math.max(0, Math.min(this.cells.length - 1, this.focusIdx + move[e.key]));
      if (e.shiftKey) {
        if (this.selection.anchor === null) this.selection.click(this.focusIdx, { shift: false, meta: false });
        this.selection.click(next, { shift: true, meta: false });
        this.renderSelection();
      }
      this.focusCell(next);
    } else if (e.key === ' ') {
      this.selection.click(this.focusIdx, { shift: false, meta: true });
      this.renderSelection();
    } else if (e.key === 'Enter') {
      this.selection.click(this.focusIdx, { shift: false, meta: false });
      this.renderSelection();
    } else if (meta && e.key.toLowerCase() === 'a') {
      this.selection.all(this.cells.length);
      this.renderSelection();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.selection.selected.size) this.deleteCbs.forEach((cb) => cb());
    } else if (e.key === 'Escape') {
      this.selection.clear();
      this.renderSelection();
    } else if (e.key === 'Home') {
      this.focusCell(0);
    } else if (e.key === 'End') {
      this.focusCell(this.cells.length - 1);
    } else return;
    e.preventDefault();
  }

  private onPointerDown(e: PointerEvent, i: number): void {
    if (e.button !== 0) return;
    const mods = { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey };
    // A plain press on an already-selected page waits for pointerup, so the whole selection
    // can be dragged; anything else selects right away.
    const deferred = !mods.shift && !mods.meta && this.selection.selected.has(i);
    if (!deferred) {
      this.selection.click(i, mods);
      this.renderSelection();
    }
    this.focusIdx = i;
    this.cells[i].focus({ preventScroll: true });
    this.cells.forEach((c, k) => (c.tabIndex = k === i ? 0 : -1));
    const [x0, y0] = [e.clientX, e.clientY];
    let dragging = false;
    let gap = -1;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START) return;
      if (!this.selection.selected.size) return;
      dragging = true;
      this.el.classList.add('dragging');
      gap = this.gapAt(ev.clientX, ev.clientY);
      this.showIndicator(gap);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', cancel);
      this.indicator.hidden = true;
      this.el.classList.remove('dragging');
      if (dragging) {
        const order = gap >= 0 ? reorder(this.cells.length, this.selection.sorted(), gap) : null;
        if (order) this.reorderCbs.forEach((cb) => cb(order));
      } else if (deferred) {
        this.selection.click(i, mods);
        this.renderSelection();
      }
    };
    const cancel = () => {
      dragging = false;
      up();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', cancel);
  }

  /** Index of the gap (0 = before the first page, count = after the last) nearest a point. */
  private gapAt(x: number, y: number): number {
    let best = -1;
    let bestD = Infinity;
    this.cells.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const d = dy * 1000 + dx; // prefer the row under the pointer
      if (d < bestD) {
        bestD = d;
        best = x < r.left + r.width / 2 ? i : i + 1;
      }
    });
    return best;
  }

  private showIndicator(gap: number): void {
    const ref = this.cells[Math.min(gap, this.cells.length - 1)];
    if (!ref) return;
    const after = gap >= this.cells.length;
    const box = this.list.getBoundingClientRect();
    const r = ref.getBoundingClientRect();
    const x = (after ? r.right : r.left) - box.left - 2;
    Object.assign(this.indicator.style, { left: `${x}px`, top: `${r.top - box.top}px`, height: `${r.height}px` });
    this.indicator.hidden = false;
  }
}
