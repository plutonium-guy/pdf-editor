/**
 * Link tool (Annotate tab): shows existing links as boxes; drag on the page to add one, click a
 * box to edit or delete it.
 */
import type { LinkStore } from '../../edit/links';
import type { Point, Rect } from '../../engine/protocol';
import type { Viewer } from '../viewer';
import type { AnnotateTools } from './tools';
import { openLinkDialog } from './link-dialog';
import { showToast } from '../toast';

const MIN = 3;
const NEAR = 3;

export class LinkLayer {
  private drag: { page: number; start: Point; cur: Point; el: HTMLElement } | null = null;
  private gen = 0;

  constructor(
    private viewer: Viewer,
    private tools: AnnotateTools,
    private store: () => LinkStore | null,
    private active: () => boolean,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', () => void this.up());
    tools.onChange(() => void this.draw());
    viewer.on('pageChange', () => void this.draw());
  }

  private get on(): boolean {
    return this.active() && this.tools.tool === 'link' && !!this.store();
  }

  /** Redraws link boxes near the current page (or removes them when the tool is off). */
  async draw(): Promise<void> {
    const gen = ++this.gen;
    for (const b of this.viewer.el.querySelectorAll('.link-box')) b.remove();
    const s = this.store();
    if (!this.on || !s) return;
    const cur = this.viewer.currentPage();
    for (let p = Math.max(0, cur - NEAR); p <= Math.min(this.viewer.pageCount - 1, cur + NEAR); p++) {
      const links = await s.list(p);
      if (gen !== this.gen) return;
      for (const l of links) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'link-box';
        b.dataset.id = l.id;
        b.title = l.target.kind === 'uri' ? l.target.value : l.target.kind === 'page' ? `Page ${l.target.value + 1}` : 'Link';
        b.setAttribute('aria-label', `Link: ${b.title}`);
        place(b, l.rect);
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        b.addEventListener('click', () => void this.edit(l.id));
        this.viewer.overlay(p).append(b);
      }
    }
  }

  private async edit(id: string): Promise<void> {
    const s = this.store();
    const l = s?.find(id);
    if (!s || !l) return;
    const r = await openLinkDialog({ target: l.target, editing: true });
    try {
      if (r === 'delete') await s.remove(id);
      else if (r) await s.update(id, r.target);
    } catch (e) {
      showToast(`Couldn't change the link: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  private down(e: PointerEvent): void {
    if (!this.on || e.button !== 0) return;
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    if (!slot) return;
    e.preventDefault();
    const page = Number(slot.dataset.page);
    const p = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const el = document.createElement('div');
    el.className = 'link-preview';
    this.viewer.overlay(page).append(el);
    this.drag = { page, start: p, cur: p, el };
    this.viewer.el.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    d.cur = this.viewer.clientToPage(d.page, e.clientX, e.clientY);
    place(d.el, box(d.start, d.cur));
  }

  private async up(): Promise<void> {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const r = box(d.start, d.cur);
    if (r[2] < MIN || r[3] < MIN) return d.el.remove();
    const res = await openLinkDialog({ editing: false });
    d.el.remove();
    if (!res || res === 'delete') return;
    try {
      await this.store()?.create(d.page, r, res.target);
    } catch (e) {
      showToast(`Couldn't add the link: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }
}

const box = (a: Point, b: Point): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
