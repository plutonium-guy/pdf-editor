/** Right panel: properties of the selected annotation, or the document's comments. */
import { turnRect } from './images';
import { DEFAULT_FAMILY, type FontLibrary } from '../../edit/fonts';
import { KIND_LABEL, type AnnotStore } from '../../edit/annotations';
import type { AnnotData, AnnotInfo } from '../../engine/protocol';
import { icon } from '../icons';
import type { Selection } from './selection';
import { SWATCHES, WIDTHS } from './tools';

const STROKED = new Set(['ink', 'rect', 'ellipse', 'line', 'arrow']);
const FILLABLE = new Set(['rect', 'ellipse']);
const FONT_SIZES = [10, 12, 14, 18, 24, 32];

const title = (a: AnnotInfo) => {
  const l = KIND_LABEL[a.kind];
  return l[0].toUpperCase() + l.slice(1);
};

export class PropertiesPanel {
  private el: HTMLElement;
  private renderSeq = 0;
  /** Listing every page waits until the first pages have rendered (see `allowComments`). */
  private commentsAllowed = false;

  constructor(
    private panel: HTMLElement,
    private store: () => AnnotStore | null,
    private selection: Selection,
    private pageCount: () => number,
    private reveal: (id: string, page: number) => void,
    private fonts?: FontLibrary,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'props';
    selection.onChange(() => void this.render());
  }

  /** Shows the panel for the open document (call on open / close / store changes). */
  async render(): Promise<void> {
    const seq = ++this.renderSeq;
    const store = this.store();
    if (!store) {
      this.el.remove();
      this.panel.querySelector('.panel-empty')?.removeAttribute('hidden');
      return;
    }
    this.panel.querySelector('.panel-empty')?.setAttribute('hidden', '');
    if (!this.el.isConnected) this.panel.append(this.el);
    const id = this.selection.selected;
    const a = id ? store.find(id) : undefined;
    // Don't rebuild under the user's cursor while they type a comment for this annotation.
    const active = document.activeElement as HTMLElement | null;
    if (a && active && this.el.contains(active) && active.dataset.for === a.id) return;
    if (a) return this.renderAnnot(store, a);
    if (!this.commentsAllowed) return this.renderComments(null);
    const all = await store.listAll(this.pageCount());
    if (seq !== this.renderSeq || this.selection.selected) return;
    this.renderComments(all);
  }

  /** Call on open (false) and once the first pages are on screen (true). */
  allowComments(on: boolean): void {
    this.commentsAllowed = on;
    if (on) void this.render();
  }

  focusComment(): void {
    this.el.querySelector<HTMLTextAreaElement>('textarea[aria-label=Comment]')?.focus();
  }

  private renderAnnot(store: AnnotStore, a: AnnotInfo): void {
    const el = this.el;
    el.replaceChildren();
    const h = document.createElement('h2');
    h.className = 'props-title';
    h.textContent = title(a);
    el.append(h);

    const d = a.data;
    if (a.own && d && d.kind !== 'image') {
      const update = (patch: Partial<AnnotData>) => void store.patch(a.id, patch);
      const sw = section('Color');
      const row = document.createElement('div');
      row.className = 'swatches';
      for (const [name, color] of SWATCHES) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.style.setProperty('--c', color);
        b.title = name;
        b.setAttribute('aria-label', name);
        b.setAttribute('aria-pressed', String(color === d.color));
        b.addEventListener('click', () => update({ color, fill: d.fill ? color : null }));
        row.append(b);
      }
      sw.append(row);
      el.append(sw);

      const op = section('Opacity');
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '10';
      range.max = '100';
      range.value = String(Math.round(d.opacity * 100));
      range.setAttribute('aria-label', 'Opacity');
      range.addEventListener('change', () => update({ opacity: Number(range.value) / 100 }));
      op.append(range);
      el.append(op);

      if (STROKED.has(d.kind)) {
        const ws = section('Width');
        const sel = select('Stroke width', WIDTHS.map((w) => [String(w), `${w} pt`]), String(d.width));
        sel.addEventListener('change', () => update({ width: Number(sel.value) }));
        ws.append(sel);
        el.append(ws);
      }
      if ((d.kind === 'text' || d.kind === 'stamp') && this.fonts) {
        const ff = section('Font');
        const fam = select('Font', [[DEFAULT_FAMILY, DEFAULT_FAMILY]], d.fontFamily ?? DEFAULT_FAMILY);
        void this.fonts.families().then((list) => {
          const names = list.filter((f) => f.category !== 'script').map((f) => f.family);
          if (!names.length) return;
          fam.replaceChildren(...names.map((n) => new Option(n, n)));
          fam.value = d.fontFamily ?? DEFAULT_FAMILY;
        });
        fam.addEventListener('change', () => update({ fontFamily: fam.value }));
        const styles = document.createElement('div');
        styles.className = 'seg';
        for (const [key, label, short] of [['bold', 'Bold', 'B'], ['italic', 'Italic', 'I']] as const) {
          if (d.kind === 'stamp' && key === 'bold') continue; // stamps are always bold
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `style-${key}`;
          b.textContent = short;
          b.title = label;
          b.setAttribute('aria-label', label);
          b.setAttribute('aria-pressed', String(!!d[key]));
          b.addEventListener('click', () => update({ [key]: b.getAttribute('aria-pressed') !== 'true' }));
          styles.append(b);
        }
        ff.append(fam, styles);
        el.append(ff);
      }
      if (d.kind === 'text') {
        const fs = section('Font size');
        const sel = select('Font size', FONT_SIZES.map((s) => [String(s), `${s} pt`]), String(d.fontSize ?? 14));
        sel.addEventListener('change', () => update({ fontSize: Number(sel.value) }));
        fs.append(sel);
        el.append(fs);
      }
      if (FILLABLE.has(d.kind)) {
        const label = document.createElement('label');
        label.className = 'props-check';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!d.fill;
        cb.addEventListener('change', () => update({ fill: cb.checked ? d.color : null }));
        label.append(cb, document.createTextNode('Fill'));
        el.append(label);
      }
    } else if (a.own && d && d.kind === 'image') {
      const rot = document.createElement('button');
      rot.type = 'button';
      rot.className = 'btn';
      rot.innerHTML = `${icon('rotateCw', 16)}<span>Rotate 90°</span>`;
      rot.setAttribute('aria-label', 'Rotate 90°');
      rot.addEventListener('click', () => {
        const cur = store.find(a.id)?.data ?? d;
        void store.patch(a.id, { rotation: ((cur.rotation ?? 0) + 1) % 4, rect: turnRect(cur.rect!) });
      });
      el.append(rot);
    } else if (!a.own) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'Made in another app: you can move it, delete it or comment on it.';
      el.append(p);
    }

    const cs = section('Comment');
    const ta = document.createElement('textarea');
    ta.className = 'props-comment';
    ta.rows = 4;
    ta.value = a.contents ?? '';
    ta.placeholder = 'Add a comment';
    ta.setAttribute('aria-label', 'Comment');
    ta.dataset.for = a.id;
    const commit = () => {
      if (store.find(a.id) && ta.value !== (store.find(a.id)!.contents ?? '')) void store.setContents(a.id, ta.value);
    };
    // Marks typed-but-uncommitted text so closing the tab still asks first.
    ta.addEventListener('input', () => (ta.dataset.pending = String(ta.value !== (a.contents ?? ''))));
    ta.addEventListener('blur', () => {
      delete ta.dataset.pending;
      commit();
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        ta.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        ta.blur();
      }
    });
    cs.append(ta);
    el.append(cs);

    if (a.author) {
      const au = document.createElement('p');
      au.className = 'muted small props-author';
      au.textContent = `By ${a.author}`;
      el.append(au);
    }

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn danger-quiet';
    del.innerHTML = `${icon('trash', 16)}<span>Delete</span>`;
    del.addEventListener('click', () => {
      this.selection.select(null);
      void store.remove(a.id);
    });
    el.append(del);
  }

  private renderComments(all: AnnotInfo[] | null): void {
    const el = this.el;
    el.replaceChildren();
    const h = document.createElement('h2');
    h.className = 'props-title';
    h.textContent = 'Comments';
    el.append(h);
    if (!all) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'Loading comments…';
      el.append(p);
      return;
    }
    const withText = all.filter((a) => a.contents?.trim());
    if (!withText.length) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'No comments yet. Select an annotation to add one.';
      el.append(p);
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'comments';
    ul.setAttribute('aria-label', 'Comments');
    let page = -1;
    for (const a of withText) {
      if (a.page !== page) {
        page = a.page;
        const g = document.createElement('li');
        g.className = 'comments-page';
        g.textContent = `Page ${page + 1}`;
        ul.append(g);
      }
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'comment-item';
      const text = document.createElement('span');
      text.className = 'comment-text';
      text.textContent = a.contents!;
      const meta = document.createElement('span');
      meta.className = 'muted small';
      meta.textContent = [title(a), a.author].filter(Boolean).join(' · ');
      b.append(text, meta);
      b.addEventListener('click', () => this.reveal(a.id, a.page));
      li.append(b);
      ul.append(li);
    }
    el.append(ul);
  }
}

function section(label: string): HTMLElement {
  const s = document.createElement('div');
  s.className = 'props-section';
  const l = document.createElement('div');
  l.className = 'props-label';
  l.textContent = label;
  s.append(l);
  return s;
}

function select(label: string, options: [string, string][], value: string): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.className = 'width-select';
  sel.setAttribute('aria-label', label);
  for (const [v, t] of options) sel.add(new Option(t, v, v === value, v === value));
  return sel;
}
