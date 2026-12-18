/**
 * Forms tab: real HTML controls over each field while the tab is active (pages near the
 * current one), committing through `FormStore` (undoable). Other tabs show only PDFium's
 * rendering of the fields.
 */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import { EDITABLE, type FormStore } from '../../edit/forms';
import type { FieldInfo } from '../../engine/protocol';
import { icon } from '../icons';
import { saveSettings } from '../save';
import { FIELD_LABEL, type FieldType } from './field-dialog';
import type { FieldEditor } from './edit';
import { showToast } from '../toast';

/** Pages either side of the current one that get controls. */
const NEAR = 3;

export class FormsTab {
  private highlight = true;
  private built = new Map<number, HTMLElement>();
  private gen = 0;

  /** Set by main.ts: starts creating a field of a type. */
  onAddField: (type: FieldType) => void = () => {};
  onDetect: () => void = () => {};
  private menu: HTMLElement | null = null;
  private editor: FieldEditor | null = null;

  /** Edit mode replaces the fill-in controls with movable boxes. */
  attachEditor(editor: FieldEditor): void {
    this.editor = editor;
    editor.onChange(() => {
      this.setTools();
      this.reset();
    });
  }

  constructor(
    private app: App,
    private viewer: Viewer,
    private store: () => FormStore | null,
  ) {
    app.ribbon.enableTab('forms');
    app.ribbon.onChange(() => this.sync());
    viewer.on('pageChange', () => this.sync());
    this.setTools();
  }

  private get active(): boolean {
    return this.app.ribbon.activeTab === 'forms' && !!this.app.doc;
  }

  /** Store changes: refresh the values of built controls (or rebuild after invalidateAll). */
  storeChanged(pages: number[]): void {
    void this.editor?.draw();
    if (!pages.length) return this.reset();
    for (const p of pages) void this.updateValues(p);
  }

  /** Rebuilds for the current document / store (main.ts calls this on open, change, close). */
  reset(): void {
    this.gen++;
    for (const el of this.built.values()) el.remove();
    this.built.clear();
    this.setTools();
    this.sync();
  }

  private addFieldButton(): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool with-label';
    b.innerHTML = `${icon('plus')}<span class="tool-label">Add field</span>`;
    b.setAttribute('aria-label', 'Add field');
    b.setAttribute('aria-haspopup', 'menu');
    b.addEventListener('click', () => this.toggleMenu(b));
    return b;
  }

  private toggleMenu(anchor: HTMLElement, items?: [string, () => void][]): void {
    if (this.menu) return this.closeMenu();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Field types');
    const entries: [string, () => void][] =
      items ?? (Object.entries(FIELD_LABEL) as [FieldType, string][]).map(([type, label]) => [label, () => this.onAddField(type)]);
    menu.setAttribute('aria-label', items ? 'Tab order' : 'Field types');
    for (const [label, act] of entries) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'menu-item';
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      item.addEventListener('click', () => {
        this.closeMenu();
        act();
      });
      menu.append(item);
    }
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeMenu();
    });
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${r.left}px`;
    menu.style.top = `${r.bottom + 4}px`;
    document.body.append(menu);
    this.menu = menu;
    (menu.firstElementChild as HTMLElement).focus();
    const outside = (e: PointerEvent) => {
      if (this.menu && !this.menu.contains(e.target as Node) && e.target !== anchor) this.closeMenu();
      else if (this.menu) window.addEventListener('pointerdown', outside, { once: true });
    };
    setTimeout(() => window.addEventListener('pointerdown', outside, { once: true }));
  }

  private closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  private detectButton(): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool with-label';
    b.innerHTML = `${icon('search')}<span class="tool-label">Detect fields</span>`;
    b.setAttribute('aria-label', 'Detect fields');
    b.title = 'Find blanks, boxes and checkboxes and turn them into fields';
    b.addEventListener('click', () => this.onDetect());
    return b;
  }

  private setTools(): void {
    const hasForm = !!this.app.doc?.info.hasForm;
    if (!hasForm) {
      const msg = document.createElement('span');
      msg.className = 'muted small toolbar-note';
      msg.textContent = this.app.doc ? 'This PDF has no form fields' : '';
      this.app.ribbon.setTools('forms', this.app.doc ? [{ id: 'add-field', el: this.addFieldButton() }, { id: 'detect', el: this.detectButton() }, 'separator', { id: 'no-fields', el: msg }] : [{ id: 'no-fields', el: msg }]);
      return;
    }
    const hl = document.createElement('button');
    hl.type = 'button';
    hl.className = 'tool with-label';
    hl.innerHTML = `${icon('highlight')}<span class="tool-label">Highlight fields</span>`;
    hl.setAttribute('aria-label', 'Highlight fields');
    hl.setAttribute('aria-pressed', String(this.highlight));
    hl.addEventListener('click', () => {
      this.highlight = !this.highlight;
      hl.setAttribute('aria-pressed', String(this.highlight));
      for (const el of this.built.values()) el.dataset.highlight = String(this.highlight);
    });
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'tool with-label';
    clear.innerHTML = `${icon('trash')}<span class="tool-label">Clear form</span>`;
    clear.title = 'Empty text fields and untick checkboxes';
    clear.addEventListener('click', () => void this.clearForm());
    const flat = document.createElement('label');
    flat.className = 'tool-check';
    flat.innerHTML = '<input type="checkbox"> Flatten when saving';
    const box = flat.querySelector('input')!;
    box.checked = saveSettings.flatten;
    box.setAttribute('aria-label', 'Flatten when saving');
    flat.title = 'Saved file gets fields and annotations as plain page content';
    box.addEventListener('change', () => (saveSettings.flatten = box.checked));
    const ed = this.editor;
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'tool with-label';
    editBtn.innerHTML = `${icon('cursor')}<span class="tool-label">Edit fields</span>`;
    editBtn.setAttribute('aria-label', 'Edit fields');
    editBtn.setAttribute('aria-pressed', String(!!ed?.on));
    editBtn.addEventListener('click', () => ed?.toggle());
    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'tool with-label';
    tabBtn.innerHTML = `<span>Tab order</span>`;
    tabBtn.setAttribute('aria-label', 'Tab order');
    tabBtn.setAttribute('aria-haspopup', 'menu');
    tabBtn.addEventListener('click', () =>
      this.toggleMenu(tabBtn, [
        ['By rows', () => void ed?.tabOrder('rows')],
        ['By columns', () => void ed?.tabOrder('columns')],
        ['Custom…', () => void ed?.tabOrder('custom')],
      ]),
    );
    this.app.ribbon.setTools('forms', [{ id: 'add-field', el: this.addFieldButton() }, { id: 'detect', el: this.detectButton() }, { id: 'edit-fields', el: editBtn }, { id: 'tab-order', el: tabBtn }, 'separator', { id: 'highlight', el: hl }, { id: 'clear', el: clear }, 'separator', { id: 'flatten', el: flat }]);
  }

  private async clearForm(): Promise<void> {
    const s = this.store();
    if (!s || !this.app.doc) return;
    try {
      await s.clear(this.app.doc.info.pageCount);
    } catch (e) {
      showToast(`Couldn't clear the form: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  /** Builds controls for pages near the current one while active; removes them otherwise. */
  private sync(): void {
    if (!this.active || !this.app.doc?.info.hasForm || this.editor?.on) {
      for (const el of this.built.values()) el.remove();
      this.built.clear();
      return;
    }
    const n = this.viewer.pageCount;
    const cur = this.viewer.currentPage();
    for (let p = Math.max(0, cur - NEAR); p <= Math.min(n - 1, cur + NEAR); p++) {
      if (!this.built.has(p)) void this.build(p);
    }
  }

  private async build(page: number): Promise<void> {
    const s = this.store();
    if (!s) return;
    const layer = document.createElement('div');
    layer.className = 'form-layer';
    layer.dataset.highlight = String(this.highlight);
    this.built.set(page, layer);
    const gen = this.gen;
    const fields = await s.list(page).catch(() => [] as FieldInfo[]);
    if (gen !== this.gen || this.built.get(page) !== layer || !this.active) return;
    // Tab order: top to bottom, then left to right.
    const sorted = fields.filter((f) => EDITABLE.has(f.kind)).sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
    for (const f of sorted) layer.append(this.control(f));
    this.viewer.overlay(page).append(layer);
  }

  private control(f: FieldInfo): HTMLElement {
    let el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const commit = (v: string | boolean) => void this.commit(f.id, v, el);
    if (f.kind === 'text') {
      el = document.createElement(f.multiline ? 'textarea' : 'input');
      if (el instanceof HTMLInputElement) el.type = 'text';
      el.addEventListener('change', () => commit(el.value));
    } else if (f.kind === 'checkbox' || f.kind === 'radio') {
      const input = document.createElement('input');
      input.type = f.kind;
      if (f.kind === 'radio') input.name = `form-${f.page}-${f.name}`;
      input.addEventListener('change', () => commit(f.kind === 'radio' ? true : input.checked));
      el = input;
    } else {
      const sel = document.createElement('select');
      if (f.kind === 'list') sel.size = Math.max(2, f.options.length);
      for (const o of f.kind === 'combo' && f.value === null ? ['', ...f.options] : f.options) {
        const opt = document.createElement('option');
        opt.value = opt.textContent = o;
        sel.append(opt);
      }
      sel.addEventListener('change', () => commit(sel.value));
      el = sel;
    }
    el.className = `form-field form-${f.kind}`;
    el.dataset.id = f.id;
    el.setAttribute('aria-label', f.kind === 'radio' ? `${f.name}: ${f.value ?? ''}` : f.name);
    const [x, y, w, h] = f.rect;
    Object.assign(el.style, {
      left: `calc(${x} * var(--s) * 1px)`,
      top: `calc(${y} * var(--s) * 1px)`,
      width: `calc(${w} * var(--s) * 1px)`,
      height: `calc(${h} * var(--s) * 1px)`,
      fontSize: `calc(${Math.min(12, Math.max(6, f.kind === 'list' ? h / Math.max(2, f.options.length) - 2 : h * 0.6))} * var(--s) * 1px)`,
    });
    if (f.readOnly) {
      el.disabled = true;
      el.title = 'This field is read-only';
    }
    this.setValue(el, f);
    return el;
  }

  private setValue(el: HTMLElement, f: FieldInfo): void {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) el.checked = f.checked;
    else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = f.value ?? '';
    else if (el instanceof HTMLSelectElement) el.value = f.value ?? (f.kind === 'combo' ? '' : '');
    if (el instanceof HTMLSelectElement && f.kind === 'list' && f.value === null) el.selectedIndex = -1;
  }

  private async updateValues(page: number): Promise<void> {
    const layer = this.built.get(page);
    const s = this.store();
    if (!layer || !s) return;
    for (const f of await s.list(page)) {
      const el = layer.querySelector<HTMLElement>(`[data-id="${f.id}"]`);
      // A focused text box keeps what the user is typing; everything else shows the document.
      const typing = el === document.activeElement && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text'));
      if (el && !typing) this.setValue(el, f);
    }
  }

  private async commit(id: string, v: string | boolean, el: HTMLElement): Promise<void> {
    const s = this.store();
    if (!s) return;
    try {
      await s.set(id, v);
    } catch (e) {
      showToast(`Couldn't change the field: ${(e as { message?: string }).message ?? e}`, 'error');
      const f = s.find(id);
      if (f) this.setValue(el, f);
    }
  }
}
