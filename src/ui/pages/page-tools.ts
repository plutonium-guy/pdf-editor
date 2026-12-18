/** "Page tools" menu (Pages tab): crop, resize, flip, N-up, alternate & mix, split in half /
 * by bookmarks, remove annotations. Applies to the selected pages, or all when none. */
import type { App } from '../app';
import type { AnnotKind } from '../../engine/protocol';
import type { PageGrid } from './grid';
import { runStructural } from '../../edit/structure';
import { baseName, downloadBytes } from '../save';
import { showToast } from '../toast';
import { zipStore } from './zip';
import { rangeLabel } from './ranges';

const SHEETS: Record<string, [number, number]> = { Letter: [612, 792], A4: [595.28, 841.89], Legal: [612, 1008], A3: [841.89, 1190.55], A5: [419.53, 595.28] };

/** A small form dialog; resolves with the named inputs' values, or null. */
export function formDialog(title: string, fields: string, submit: string, check?: (v: Record<string, string>) => string | null): Promise<Record<string, string> | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-label', title);
  dlg.innerHTML = `<form method="dialog" class="dialog-body" novalidate><h2></h2>${fields}<p class="form-error" role="alert" hidden></p>
    <div class="dialog-actions"><button type="button" class="btn" data-v="cancel">Cancel</button><button type="submit" class="btn primary"></button></div></form>`;
  dlg.querySelector('h2')!.textContent = title;
  dlg.querySelector('button[type=submit]')!.textContent = submit;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: Record<string, string> | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const v: Record<string, string> = {};
      for (const el of dlg.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')) {
        if (el instanceof HTMLInputElement && el.type === 'radio') {
          if (el.checked) v[el.name] = el.value;
        } else v[el.name] = el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value;
      }
      const problem = check?.(v);
      if (problem) {
        const err = dlg.querySelector<HTMLElement>('.form-error')!;
        err.textContent = problem;
        err.hidden = false;
        return;
      }
      done(v);
    });
    dlg.showModal();
    dlg.querySelector<HTMLElement>('[name]')?.focus();
  });
}

export class PageTools {
  private menu: HTMLElement | null = null;
  private picker: HTMLInputElement;

  constructor(
    private app: App,
    private grid: PageGrid,
  ) {
    this.picker = document.createElement('input');
    this.picker.type = 'file';
    this.picker.accept = 'application/pdf,.pdf';
    this.picker.hidden = true;
    this.picker.setAttribute('aria-label', 'PDF to mix in');
    this.picker.addEventListener('change', () => {
      const f = this.picker.files?.[0];
      this.picker.value = '';
      if (f) void this.alternate(f);
    });
    app.root.append(this.picker);
  }

  /** The selected pages, or every page. */
  private targets(): number[] {
    const sel = this.grid.selection.sorted();
    return sel.length ? sel : [...Array(this.app.doc?.info.pageCount ?? 0).keys()];
  }

  private which(): string {
    const sel = this.grid.selection.sorted();
    return sel.length ? `the selected page${sel.length === 1 ? '' : 's'}` : 'every page';
  }

  button(): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool with-label';
    b.innerHTML = '<span class="tool-label">Page tools ▾</span>';
    b.setAttribute('aria-label', 'Page tools');
    b.setAttribute('aria-haspopup', 'menu');
    b.addEventListener('click', () => this.toggle(b));
    return b;
  }

  private toggle(anchor: HTMLElement): void {
    if (this.menu) return this.close();
    const items: [string, () => void | Promise<void>][] = [
      ['Crop…', () => this.crop()],
      ['Resize…', () => this.resize()],
      ['Flip horizontally', () => this.flip(true)],
      ['Flip vertically', () => this.flip(false)],
      ['N-up…', () => this.nUp()],
      ['Alternate & mix…', () => this.picker.click()],
      ['Split in half', () => this.splitHalf()],
      ['Split by bookmarks', () => this.splitBookmarks()],
      ['Remove annotations…', () => this.removeAnnots()],
    ];
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Page tools');
    for (const [label, act] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'menu-item';
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.addEventListener('click', () => {
        this.close();
        void Promise.resolve(act()).catch((e) => showToast(`${label.replace(/…$/, '')} failed: ${(e as Error).message ?? e}`, 'error'));
      });
      menu.append(b);
    }
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.close();
        anchor.focus();
      }
    });
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${r.left}px`;
    menu.style.top = `${r.bottom + 4}px`;
    document.body.append(menu);
    this.menu = menu;
    (menu.firstElementChild as HTMLElement).focus();
    const outside = (e: PointerEvent) => {
      if (this.menu && !this.menu.contains(e.target as Node) && e.target !== anchor) this.close();
      else if (this.menu) window.addEventListener('pointerdown', outside, { once: true });
    };
    setTimeout(() => window.addEventListener('pointerdown', outside, { once: true }));
  }

  private close(): void {
    this.menu?.remove();
    this.menu = null;
  }

  private async crop(): Promise<void> {
    const num = (n: string) => `<label class="field"><span>${n}</span><input class="text-input num" type="number" min="0" value="36" name="${n.toLowerCase()}" aria-label="${n}"></label>`;
    const v = await formDialog('Crop pages', `<p class="muted small">Margins to cut off ${this.which()}, in points (72 = 1 inch).</p><div class="field-row">${['Top', 'Right', 'Bottom', 'Left'].map(num).join('')}</div>`, 'Crop');
    if (!v) return;
    const pages = this.targets();
    const m = [v.top, v.right, v.bottom, v.left].map(Number) as [number, number, number, number];
    await runStructural(this.app, 'Crop pages', async (e) => void (await e.cropPages(pages, m)));
  }

  private async resize(): Promise<void> {
    const v = await formDialog(
      'Resize pages',
      `<div class="field-row"><label class="field"><span>Size</span><select name="size" aria-label="Size">${Object.keys(SHEETS).map((k) => `<option>${k}</option>`).join('')}</select></label>
       <label class="field"><span>Orientation</span><select name="orient" aria-label="Orientation"><option value="p">Portrait</option><option value="l">Landscape</option></select></label></div>
       <p class="muted small">Content is scaled to fit and centred.</p>`,
      'Resize',
    );
    if (!v) return;
    const [w, h] = SHEETS[v.size];
    const size: [number, number] = v.orient === 'l' ? [h, w] : [w, h];
    const pages = this.targets();
    await runStructural(this.app, 'Resize pages', async (e) => void (await e.resizePages(pages, size)));
  }

  private async flip(horizontal: boolean): Promise<void> {
    const pages = this.targets();
    await runStructural(this.app, horizontal ? 'Flip horizontally' : 'Flip vertically', async (e) => void (await e.flipPages(pages, horizontal)), { pagesChanged: false });
  }

  private async nUp(): Promise<void> {
    const v = await formDialog(
      'Pages per sheet',
      `<div class="field-row"><label class="field"><span>Pages per sheet</span><select name="n" aria-label="Pages per sheet"><option>2</option><option selected>4</option><option>6</option><option>9</option></select></label>
       <label class="field"><span>Sheet</span><select name="sheet" aria-label="Sheet">${Object.keys(SHEETS).map((k) => `<option>${k}</option>`).join('')}</select></label></div>`,
      'Create',
    );
    if (!v || !this.app.doc) return;
    const n = Number(v.n);
    const [cols, rows] = n === 2 ? [1, 2] : n === 4 ? [2, 2] : n === 6 ? [2, 3] : [3, 3];
    let [w, h] = SHEETS[v.sheet];
    if (n === 2) [w, h] = [h, w]; // two pages side by side on a landscape sheet
    const bytes = await (await this.app.getEngine()).nUp(n === 2 ? 2 : cols, n === 2 ? 1 : rows, [w, h]);
    downloadBytes(bytes, `${baseName(this.app.doc.name)} (${n}-up).pdf`);
  }

  private async alternate(file: File): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const n = doc.info.pageCount;
    await runStructural(this.app, 'Alternate & mix', async (e) => {
      const { added } = await e.importPages(await file.arrayBuffer(), n);
      const order: number[] = [];
      for (let i = 0; i < Math.max(n, added); i++) {
        if (i < n) order.push(i);
        if (i < added) order.push(n + i);
      }
      await e.movePages(order);
    });
  }

  private async splitHalf(): Promise<void> {
    const pages = this.targets();
    await runStructural(this.app, 'Split in half', async (e) => void (await e.splitInHalf(pages)));
  }

  private async splitBookmarks(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const e = await this.app.getEngine();
    const starts = [...new Set((await e.outline()).map((o) => o.page).filter((p): p is number => p !== null))].sort((a, b) => a - b);
    if (!starts.length) return showToast('This PDF has no bookmarks to split by.');
    if (starts[0] !== 0) starts.unshift(0);
    const groups = starts.map((s, i) => Array.from({ length: (starts[i + 1] ?? doc.info.pageCount) - s }, (_, k) => s + k));
    const base = baseName(doc.name);
    const files = [];
    for (const g of groups) files.push({ name: `${base} (${rangeLabel(g)}).pdf`, bytes: await e.extractPages(g) });
    if (files.length === 1) downloadBytes(files[0].bytes, files[0].name);
    else downloadBytes(zipStore(files), `${base} (split).zip`, 'application/zip');
  }

  private async removeAnnots(): Promise<void> {
    const groups: [string, AnnotKind[]][] = [
      ['Highlights, underlines and strikeouts', ['highlight', 'underline', 'strikeout']],
      ['Drawings and shapes', ['ink', 'rect', 'ellipse', 'line', 'arrow']],
      ['Notes', ['note']],
      ['Text boxes and stamps', ['text', 'stamp', 'image']],
      ['Other', ['other']],
    ];
    const v = await formDialog(
      'Remove annotations',
      `<div class="field-checks" style="flex-direction:column">${groups.map(([l], i) => `<label><input type="checkbox" name="g${i}" checked> ${l}</label>`).join('')}</div>`,
      'Remove',
      (x) => (groups.some((_, i) => x[`g${i}`]) ? null : 'Choose at least one kind.'),
    );
    if (!v) return;
    const all = groups.every((_, i) => v[`g${i}`]);
    const kinds = all ? [] : groups.flatMap(([, k], i) => (v[`g${i}`] ? k : []));
    let n = 0;
    await runStructural(this.app, 'Remove annotations', async (e) => void (n = await e.removeAnnotations(kinds)), { pagesChanged: false });
    showToast(n ? `Removed ${n} annotation${n === 1 ? '' : 's'}.` : 'No annotations of those kinds.');
  }
}
