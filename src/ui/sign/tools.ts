/** Sign tab: add / reuse / delete signatures, initials and date; click-to-place mode. */
import { DEFAULT_FAMILY } from '../../edit/fonts';
import type { AnnotStore } from '../../edit/annotations';
import type { AnnotData, ImageData as RgbaImage, Point, Rect } from '../../engine/protocol';
import { icon } from '../icons';
import type { Ribbon } from '../ribbon';
import type { Viewer } from '../viewer';
import type { Selection } from '../annotate/selection';
import type { AnnotateTools } from '../annotate/tools';
import { openSignDialog } from './sign-dialog';
import { decodeSignature, deleteSignature, loadSignatures, type SavedSignature } from './signatures';

const SIGNATURE_WIDTH = 160;
const INITIALS_WIDTH = 60;
const DATE_SIZE = 12;

type Pending =
  | { kind: 'image'; image: RgbaImage; url: string; width: number }
  | { kind: 'date'; text: string };

/** Today as yyyy-mm-dd in local time. */
export function today(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class SignTools {
  private pending: Pending | null = null;
  private ghost: HTMLElement | null = null;
  private savedEl: HTMLElement;

  constructor(
    private ribbon: Ribbon,
    private viewer: Viewer,
    private store: () => AnnotStore | null,
    private annotTools: AnnotateTools,
    private selection: Selection,
  ) {
    this.savedEl = document.createElement('div');
    this.savedEl.className = 'sig-list';
    this.savedEl.setAttribute('role', 'group');
    this.savedEl.setAttribute('aria-label', 'Saved signatures');
    ribbon.setTools('sign', [
      { id: 'sign-add', label: 'Add signature', icon: 'signature', showLabel: true, onSelect: () => void this.add() },
      { id: 'sign-saved', el: this.savedEl },
      'separator',
      { id: 'sign-initials', label: 'Initials', icon: 'initials', showLabel: true, onSelect: () => void this.add(true) },
      { id: 'sign-date', label: 'Date', icon: 'calendar', showLabel: true, onSelect: () => this.arm({ kind: 'date', text: today() }) },
    ]);
    ribbon.enableTab('sign');
    ribbon.onChange((tab) => {
      if (tab !== 'sign') this.disarm();
      else {
        this.annotTools.setTool('select');
        this.renderSaved();
      }
    });
    const el = viewer.el;
    // Capture phase so placement wins over selection while armed.
    el.addEventListener('pointerdown', (e) => this.down(e), true);
    el.addEventListener('pointermove', (e) => this.hover(e));
    el.addEventListener('pointerleave', () => this.ghost?.remove());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.pending) {
        e.preventDefault();
        e.stopPropagation();
        this.disarm();
      }
    }, true);
    this.renderSaved();
  }

  private async add(initials = false): Promise<void> {
    const r = await openSignDialog(initials ? { title: 'Add initials', startTab: 'type', placeholder: 'Initials' } : {});
    this.renderSaved();
    if (!r) return;
    this.arm({ kind: 'image', image: r.image, url: r.signature.dataUrl, width: initials ? INITIALS_WIDTH : SIGNATURE_WIDTH });
  }

  private renderSaved(): void {
    const list = loadSignatures();
    this.savedEl.replaceChildren();
    this.savedEl.hidden = list.length === 0;
    list.forEach((s, i) => {
      const item = document.createElement('span');
      item.className = 'sig-item';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sig-thumb';
      b.setAttribute('aria-label', `Signature ${i + 1}`);
      b.title = 'Place this signature';
      const img = document.createElement('img');
      img.src = s.dataUrl;
      img.alt = '';
      b.append(img);
      b.addEventListener('click', () => void this.useSaved(s));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sig-del';
      del.setAttribute('aria-label', `Delete signature ${i + 1}`);
      del.title = 'Delete saved signature';
      del.innerHTML = icon('close', 12);
      del.addEventListener('click', () => {
        deleteSignature(s.id);
        this.renderSaved();
      });
      item.append(b, del);
      this.savedEl.append(item);
    });
  }

  private async useSaved(s: SavedSignature): Promise<void> {
    const image = await decodeSignature(s);
    this.arm({ kind: 'image', image, url: s.dataUrl, width: SIGNATURE_WIDTH });
  }

  private arm(p: Pending): void {
    this.disarm();
    this.pending = p;
    this.selection.select(null);
    this.viewer.el.dataset.placing = 'true';
    const g = document.createElement(p.kind === 'image' ? 'img' : 'div');
    g.className = 'place-ghost';
    if (p.kind === 'image') {
      (g as HTMLImageElement).src = p.url;
      g.style.width = `calc(${p.width} * var(--s) * 1px)`;
    } else {
      g.textContent = p.text;
      g.style.fontSize = `calc(${DATE_SIZE} * var(--s) * 1px)`;
    }
    this.ghost = g;
  }

  private disarm(): void {
    this.pending = null;
    this.ghost?.remove();
    this.ghost = null;
    delete this.viewer.el.dataset.placing;
  }

  private pageAt(e: PointerEvent): number | null {
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    return slot ? Number(slot.dataset.page) : null;
  }

  private hover(e: PointerEvent): void {
    const g = this.ghost;
    const p = this.pending;
    if (!g || !p) return;
    const page = this.pageAt(e);
    if (page === null) return g.remove();
    const [x, y] = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const overlay = this.viewer.overlay(page);
    if (g.parentElement !== overlay) overlay.append(g);
    const r = this.rectAt(p, [x, y]);
    g.style.left = `calc(${r[0]} * var(--s) * 1px)`;
    g.style.top = `calc(${r[1]} * var(--s) * 1px)`;
  }

  private rectAt(p: Pending, [x, y]: Point): Rect {
    if (p.kind === 'image') {
      const w = p.width;
      const h = (w * p.image.height) / p.image.width;
      return [x - w / 2, y - h / 2, w, h];
    }
    const w = p.text.length * DATE_SIZE * 0.56 + 8;
    return [x, y - DATE_SIZE * 0.7, w, DATE_SIZE * 1.2 + 4];
  }

  private down(e: PointerEvent): void {
    const p = this.pending;
    const store = this.store();
    if (!p || !store || e.button !== 0 || this.ribbon.activeTab !== 'sign') return;
    const page = this.pageAt(e);
    if (page === null) return;
    e.preventDefault();
    e.stopPropagation();
    const pt = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const rect = this.rectAt(p, pt);
    const base = { rects: [] as Rect[], paths: [] as Point[][], opacity: 1, width: 1, fill: null };
    const data: AnnotData = p.kind === 'image'
      ? { ...base, kind: 'image', rect, color: '#000000', text: null, fontSize: null, image: p.image }
      : { ...base, kind: 'text', rect, color: '#17181c', text: p.text, fontSize: DATE_SIZE, fontFamily: DEFAULT_FAMILY };
    this.disarm();
    this.annotTools.setTool('select');
    void store.create(page, data).then((id) => this.selection.select(id));
  }
}
