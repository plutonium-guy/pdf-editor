/** Pages tab: the page grid replaces the page view; toolbar runs undoable page operations. */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import { runStructural } from '../../edit/structure';
import type { Engine } from '../../engine/client';
import type { EngineError } from '../../engine/protocol';
import { askPassword } from '../password-dialog';
import { baseName, downloadBytes } from '../save';
import { showToast } from '../toast';
import { PageGrid } from './grid';
import { PageTools } from './page-tools';
import { IMAGE_ACCEPT, imageFilesToPdf, isImageFile } from '../../edit/image-files';
import { everyN, parseRanges, rangeLabel } from './ranges';
import { zipStore } from './zip';

/** Thrown inside a structural op to abandon it without an error message. */
class Abandoned extends Error {}

export const NEED_ONE_PAGE = 'A PDF needs at least one page';

export class PagesTab {
  readonly grid: PageGrid;
  private picker!: HTMLInputElement;

  constructor(
    private app: App,
    private viewer: Viewer,
    render: (i: number, s: number) => Promise<ImageBitmap>,
  ) {
    this.grid = new PageGrid(render);
    app.canvasArea.append(this.grid.el);
    this.grid.onReorder((order) => void this.move(order));
    this.grid.onDelete(() => void this.remove());
    this.grid.onSelectionChange(() => this.syncButtons());
    app.ribbon.setTools('pages', [
      { id: 'pages-rotate-left', label: 'Rotate left', icon: 'rotateLeft', showLabel: true, onSelect: () => void this.rotate(-1) },
      { id: 'pages-rotate-right', label: 'Rotate right', icon: 'rotateRight', showLabel: true, onSelect: () => void this.rotate(1) },
      { id: 'pages-delete', label: 'Delete', icon: 'trash', shortcut: 'Delete', showLabel: true, onSelect: () => void this.remove() },
      { id: 'pages-insert-blank', label: 'Insert blank page', icon: 'pagePlus', showLabel: true, onSelect: () => void this.insertBlank() },
      'separator',
      { id: 'pages-extract', label: 'Extract', icon: 'extract', showLabel: true, onSelect: () => void this.extract() },
      { id: 'pages-add', label: 'Add files', icon: 'merge', showLabel: true, onSelect: () => this.picker.click() },
      { id: 'pages-split', label: 'Split', icon: 'split', showLabel: true, onSelect: () => void this.split() },
      { id: 'pages-tools', el: new PageTools(app, this.grid).button() },
    ]);
    this.picker = document.createElement('input');
    this.picker.type = 'file';
    this.picker.multiple = true;
    this.picker.accept = `application/pdf,.pdf,${IMAGE_ACCEPT}`;
    this.picker.hidden = true;
    this.picker.setAttribute('aria-label', 'Add PDF files');
    this.picker.addEventListener('change', () => {
      const files = [...(this.picker.files ?? [])];
      this.picker.value = '';
      if (files.length) void this.addFiles(files);
    });
    app.root.append(this.picker);
    app.addFiles = (files) => this.addFiles(files);
    app.ribbon.enableTab('pages');
    app.ribbon.onChange(() => this.reload());
  }

  private get active(): boolean {
    return this.app.ribbon.activeTab === 'pages' && !!this.app.doc;
  }

  /** Shows the grid (Pages tab) or the page view (other tabs) for the current document. */
  reload(): void {
    if (this.active) {
      this.viewer.el.hidden = true;
      this.grid.show(this.app.doc!.info.pageSizes);
    } else {
      this.grid.hide();
      this.viewer.el.hidden = false;
    }
    this.syncButtons();
  }

  invalidate(pages?: number[]): void {
    if (this.active) this.grid.invalidate(pages);
  }

  private syncButtons(): void {
    if (this.app.ribbon.activeTab !== 'pages') return;
    const none = this.grid.selection.selected.size === 0;
    for (const id of ['pages-rotate-left', 'pages-rotate-right', 'pages-delete', 'pages-extract']) {
      const b = this.app.ribbon.toolbarEl.querySelector<HTMLButtonElement>(`[data-tool="${id}"]`);
      if (b) b.disabled = none;
    }
  }

  private async run(label: string, op: (e: Engine) => Promise<void>): Promise<boolean> {
    try {
      await runStructural(this.app, label, op);
      return true;
    } catch (e) {
      showToast(`Couldn't ${label.toLowerCase()}: ${(e as { message?: string }).message ?? e}`, 'error');
      return false;
    }
  }

  private async rotate(turns: number): Promise<void> {
    const pages = this.grid.selection.sorted();
    if (!pages.length) return;
    if (await this.run(turns > 0 ? 'Rotate right' : 'Rotate left', async (e) => void (await e.rotatePages(pages, turns)))) {
      this.grid.setSelection(pages);
    }
  }

  private async remove(): Promise<void> {
    const pages = this.grid.selection.sorted();
    if (!pages.length || !this.app.doc) return;
    if (pages.length >= this.app.doc.info.pageCount) {
      showToast(NEED_ONE_PAGE, 'error');
      return;
    }
    if (await this.run(pages.length > 1 ? 'Delete pages' : 'Delete page', async (e) => void (await e.deletePages(pages)))) {
      this.grid.setSelection([]);
    }
  }

  private async insertBlank(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const sel = this.grid.selection.sorted();
    const at = sel.length ? sel[sel.length - 1] + 1 : doc.info.pageCount;
    const size = doc.info.pageSizes[at - 1] ?? [612, 792];
    if (await this.run('Insert blank page', async (e) => void (await e.insertBlank(at, size)))) {
      this.grid.setSelection([at]);
    }
  }

  private async move(order: number[]): Promise<void> {
    const moved = this.grid.selection.sorted();
    if (await this.run(moved.length > 1 ? 'Move pages' : 'Move page', async (e) => void (await e.movePages(order)))) {
      this.grid.setSelection(moved.map((p) => order.indexOf(p)));
    }
  }

  /** Inserts every file's pages after the selection (or at the end), in order, as one undo
   * step. Password-protected files ask for the password; corrupt ones are skipped. */
  async addFiles(files: File[]): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const sel = this.grid.selection.sorted();
    const start = sel.length ? sel[sel.length - 1] + 1 : doc.info.pageCount;
    let added = 0;
    const label = files.length > 1 ? 'Add files' : 'Add file';
    try {
      await runStructural(this.app, label, async (e) => {
        for (const f of files) added += await this.importOne(e, f, start + added);
        if (!added) throw new Abandoned();
      });
    } catch (err) {
      if (!(err instanceof Abandoned)) showToast(`Couldn't add files: ${(err as { message?: string }).message ?? err}`, 'error');
      return;
    }
    this.grid.setSelection(Array.from({ length: added }, (_, k) => start + k));
  }

  /** Pages added from one file (0 when skipped). */
  private async importOne(e: Engine, file: File, at: number): Promise<number> {
    if (isImageFile(file)) {
      try {
        const bytes = await imageFilesToPdf([file], { size: 'fit', orientation: 'auto', margin: 0 });
        return (await e.importPages(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, at)).added;
      } catch (err) {
        showToast(`Couldn’t add “${file.name}” — it isn’t a readable image.`, 'error');
        return 0;
      }
    }
    const attempt = async (pw?: string) => (await e.importPages(await file.arrayBuffer(), at, pw)).added;
    try {
      return await attempt();
    } catch (first) {
      let err = first;
      if ((err as EngineError).code === 'password_required') {
        let n = 0;
        try {
          const ok = await askPassword(file.name, async (pw) => {
            try {
              n = await attempt(pw);
              return true;
            } catch (e2) {
              if ((e2 as EngineError).code === 'wrong_password') return false;
              throw e2;
            }
          });
          return ok ? n : 0;
        } catch (e2) {
          err = e2;
        }
      }
      const code = (err as EngineError).code;
      const why = code === 'corrupt' ? 'it isn’t a valid PDF' : code === 'too_large' ? 'the result would be larger than 200 MB' : (err as EngineError).message;
      showToast(`Couldn’t add “${file.name}” — ${why}.`, 'error');
      return 0;
    }
  }

  private async extract(): Promise<void> {
    const doc = this.app.doc;
    const pages = this.grid.selection.sorted();
    if (!doc || !pages.length) return;
    try {
      const bytes = await (await this.app.getEngine()).extractPages(pages);
      downloadBytes(bytes, `${baseName(doc.name)} (${rangeLabel(pages)}).pdf`);
    } catch (e) {
      showToast(`Couldn't extract pages: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  private async split(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const groups = await splitDialog(doc.info.pageCount);
    if (!groups) return;
    try {
      const e = await this.app.getEngine();
      const base = baseName(doc.name);
      const files = [];
      for (const g of groups) files.push({ name: `${base} (${rangeLabel(g)}).pdf`, bytes: await e.extractPages(g) });
      if (files.length === 1) downloadBytes(files[0].bytes, files[0].name);
      else downloadBytes(zipStore(files), `${base} (split).zip`, 'application/zip');
    } catch (err) {
      showToast(`Couldn't split: ${(err as { message?: string }).message ?? err}`, 'error');
    }
  }
}

/** Asks how to split; resolves the page groups (one output file each) or null. */
function splitDialog(pageCount: number): Promise<number[][] | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog split-dialog';
  dlg.setAttribute('aria-labelledby', 'split-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="split-title">Split into separate PDFs</h2>
      <label class="split-row"><input type="radio" name="split-mode" value="every" checked> Every
        <input class="text-input num" type="number" min="1" max="${pageCount}" value="1" aria-label="Pages per file"> pages</label>
      <label class="split-row"><input type="radio" name="split-mode" value="ranges"> Ranges
        <input class="text-input" type="text" placeholder="1-3, 4, 5-end" aria-label="Page ranges" spellcheck="false"></label>
      <p class="muted small">Each part becomes its own PDF; several parts download as one .zip.</p>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Split</button>
      </div>
    </form>`;
  const every = dlg.querySelector<HTMLInputElement>('[aria-label="Pages per file"]')!;
  const ranges = dlg.querySelector<HTMLInputElement>('[aria-label="Page ranges"]')!;
  const mode = (v: string) => dlg.querySelector<HTMLInputElement>(`input[name=split-mode][value=${v}]`)!;
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  every.addEventListener('focus', () => (mode('every').checked = true));
  ranges.addEventListener('focus', () => (mode('ranges').checked = true));
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: number[][] | null) => {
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
      let groups: number[][] | { error: string };
      if (mode('every').checked) {
        const n = Number(every.value);
        groups = Number.isInteger(n) && n >= 1 ? everyN(pageCount, n) : { error: 'Enter a whole number of pages, 1 or more' };
      } else {
        groups = parseRanges(ranges.value, pageCount);
      }
      if ('error' in groups) {
        error.textContent = groups.error;
        error.hidden = false;
        return;
      }
      done(groups);
    });
    dlg.showModal();
    every.focus();
  });
}
