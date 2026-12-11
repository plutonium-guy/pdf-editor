/** Pages tab: the page grid replaces the page view; toolbar runs undoable page operations. */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import { runStructural } from '../../edit/structure';
import type { Engine } from '../../engine/client';
import { showToast } from '../toast';
import { PageGrid } from './grid';

export const NEED_ONE_PAGE = 'A PDF needs at least one page';

export class PagesTab {
  readonly grid: PageGrid;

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
    ]);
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
    for (const id of ['pages-rotate-left', 'pages-rotate-right', 'pages-delete']) {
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
}
