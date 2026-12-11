/**
 * "Edit fields" mode (Forms tab): every field shows as a box you can move, resize (corner
 * handle), double-click to rename / change options, or select and delete. Plus tab order.
 * Every change is one undoable pdf-lib edit.
 */
import type { PDFDocument, PDFField, PDFPage, PDFWidgetAnnotation } from 'pdf-lib';
import type { App } from '../app';
import type { Viewer } from '../viewer';
import type { FormStore } from '../../edit/forms';
import type { ObjectEdits, PdfLib } from '../../edit/objects';
import type { FieldInfo, Rect } from '../../engine/protocol';
import { openFieldDialog, type FieldSpec, type FieldType } from './field-dialog';
import { showToast } from '../toast';

const NEAR = 3;
const MIN = 6;

type UserRect = { x: number; y: number; width: number; height: number };

export class FieldEditor {
  on = false;
  private gen = 0;
  private selected: string | null = null;
  private listeners: (() => void)[] = [];

  constructor(
    private app: App,
    private viewer: Viewer,
    private store: () => FormStore | null,
    private objects: ObjectEdits,
  ) {
    viewer.on('pageChange', () => void this.draw());
    app.ribbon.onChange(() => {
      if (app.ribbon.activeTab !== 'forms' && this.on) this.toggle(false);
    });
    window.addEventListener('keydown', (e) => {
      if (!this.on || !this.selected || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
      if ((e.target as HTMLElement).closest('input, textarea, select, dialog')) return;
      e.preventDefault();
      void this.remove(this.selected);
    });
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  toggle(on = !this.on): void {
    this.on = on;
    this.selected = null;
    this.listeners.forEach((l) => l());
    void this.draw();
  }

  /** Redraws the boxes (store changes, paging, toggling). */
  async draw(): Promise<void> {
    const gen = ++this.gen;
    for (const b of this.viewer.el.querySelectorAll('.field-edit-box')) b.remove();
    const s = this.store();
    if (!this.on || !s) return;
    const cur = this.viewer.currentPage();
    for (let p = Math.max(0, cur - NEAR); p <= Math.min(this.viewer.pageCount - 1, cur + NEAR); p++) {
      const fields = await s.list(p);
      if (gen !== this.gen) return;
      for (const f of fields) this.viewer.overlay(p).append(this.box(f));
    }
  }

  private key(f: FieldInfo): string {
    return `${f.page}:${f.id}`;
  }

  private box(f: FieldInfo): HTMLElement {
    const b = document.createElement('div');
    b.className = 'field-edit-box';
    b.dataset.name = f.name;
    b.dataset.kind = f.kind;
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', `Field ${f.name}${f.kind === 'radio' && f.value ? `: ${f.value}` : ''}`);
    b.title = `${f.name} — drag to move, double-click to edit`;
    if (this.selected === this.key(f)) b.classList.add('selected');
    const label = document.createElement('span');
    label.textContent = f.kind === 'radio' && f.value ? `${f.name}: ${f.value}` : f.name;
    const handle = document.createElement('div');
    handle.className = 'handle';
    b.append(label, handle);
    place(b, f.rect);
    b.addEventListener('pointerdown', (e) => this.drag(e, f, b, e.target === handle));
    b.addEventListener('dblclick', () => void this.edit(f));
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.edit(f);
    });
    return b;
  }

  private drag(e: PointerEvent, f: FieldInfo, el: HTMLElement, resize: boolean): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    this.selected = this.key(f);
    for (const x of this.viewer.el.querySelectorAll('.field-edit-box.selected')) x.classList.remove('selected');
    el.classList.add('selected');
    el.focus({ preventScroll: true });
    const start = this.viewer.clientToPage(f.page, e.clientX, e.clientY);
    let rect: Rect = [...f.rect];
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const p = this.viewer.clientToPage(f.page, ev.clientX, ev.clientY);
      const [dx, dy] = [p[0] - start[0], p[1] - start[1]];
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      const [x, y, w, h] = f.rect;
      rect = resize ? [x, y, Math.max(MIN, w + dx), Math.max(MIN, h + dy)] : [x + dx, y + dy, w, h];
      place(el, rect);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      if (moved) void this.setRect(f, rect);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  }

  /** The pdf-lib field and the widget that sits at `f.rect`. */
  private async locate(pdf: PDFDocument, f: FieldInfo): Promise<{ field: PDFField; widget: PDFWidgetAnnotation; page: PDFPage }> {
    const field = pdf.getForm().getField(f.name);
    const target = await this.objects.pdfRect(f.page, f.rect);
    // Only widgets listed on this page (a field can have look-alike widgets on other pages).
    const page = pdf.getPage(f.page);
    const onPage = new Set((page.node.Annots()?.asArray() ?? []).map((r) => pdf.context.lookup(r)));
    const widget = field.acroField.getWidgets().find((w) => {
      const r = w.getRectangle();
      return onPage.has(w.dict) && Math.abs(r.x - target.x) < 2 && Math.abs(r.y - target.y) < 2 && Math.abs(r.width - target.width) < 2 && Math.abs(r.height - target.height) < 2;
    });
    if (!widget) throw new Error('the field’s box wasn’t found on this page');
    return { field, widget, page };
  }

  private async setRect(f: FieldInfo, rect: Rect): Promise<void> {
    const to = await this.objects.pdfRect(f.page, rect);
    await this.run(f.name ? `Move field “${f.name}”` : 'Move field', async (pdf) => {
      const { field, widget } = await this.locate(pdf, f);
      widget.setRectangle(to);
      pdf.getForm().markFieldAsDirty(field.ref);
    });
  }

  private async remove(key: string): Promise<void> {
    const [page, id] = key.split(':');
    const f = (await this.store()?.list(Number(page)))?.find((x) => x.id === id);
    if (!f) return;
    this.selected = null;
    await this.run(`Delete field “${f.name}”`, async (pdf) => {
      const { field } = await this.locate(pdf, f);
      deleteField(pdf, field);
    });
  }

  private async edit(f: FieldInfo): Promise<void> {
    const lib = await this.objects.load();
    const pdf = await lib.PDFDocument.load(await (await this.app.getEngine()).exportBytes(), { updateMetadata: false });
    let field: PDFField;
    try {
      field = pdf.getForm().getField(f.name);
    } catch {
      return;
    }
    const type = typeOf(lib, field);
    if (!type) return showToast('This kind of field can’t be edited here.');
    const initial = specOf(lib, field, type, f);
    const others = new Set(pdf.getForm().getFields().map((x) => x.getName()).filter((n) => n !== f.name));
    const parent = f.name.includes('.') ? f.name.slice(0, f.name.lastIndexOf('.') + 1) : '';
    const spec = await openFieldDialog(
      type,
      f.name,
      async (s) => {
        if (others.has(s.name)) return `A field named “${s.name}” already exists.`;
        // Dotted names are a hierarchy: only the last part belongs to this field.
        if (!s.name.startsWith(parent) || s.name.slice(parent.length).includes('.')) return `Only the last part of the name can be changed (it must start with “${parent}”).`;
        return null;
      },
      initial,
    );
    if (!spec) return;
    await this.run(`Edit field “${f.name}”`, async (doc, l) => {
      const fld = doc.getForm().getField(f.name);
      applySpec(l, fld, spec);
      doc.getForm().markFieldAsDirty(fld.ref);
    });
  }

  /** Tab order of `page`: rows / columns (/Tabs), or a custom order of its fields. */
  async tabOrder(mode: 'rows' | 'columns' | 'custom'): Promise<void> {
    const page = this.viewer.currentPage();
    if (mode !== 'custom') {
      await this.run(`Tab order by ${mode}`, (pdf, l) => {
        pdf.getPage(page).node.set(l.PDFName.of('Tabs'), l.PDFName.of(mode === 'rows' ? 'R' : 'C'));
      });
      return;
    }
    const fields = (await this.store()?.list(page)) ?? [];
    if (!fields.length) return showToast('This page has no fields.');
    const order = await openTabOrderDialog(fields);
    if (!order) return;
    const targets = await Promise.all(order.map((f) => this.objects.pdfRect(page, f.rect)));
    await this.run(
      'Custom tab order',
      (pdf, l) => {
        const p = pdf.getPage(page);
        const annots = p.node.Annots();
        if (!annots) return;
        const refs = annots.asArray();
        // Widgets in the chosen order, after every other annotation (kept in place).
        const isAt = (ref: unknown, t: UserRect) => {
          const d = pdf.context.lookup(ref as never) as unknown as { lookup(k: unknown): unknown } | undefined;
          const r = (d?.lookup(l.PDFName.of('Rect')) as { asRectangle?: () => UserRect } | undefined)?.asRectangle?.();
          return !!r && Math.abs(r.x - t.x) < 2 && Math.abs(r.y - t.y) < 2;
        };
        const widgets = targets.map((t) => refs.find((r) => isAt(r, t))).filter((r): r is NonNullable<typeof r> => !!r);
        const rest = refs.filter((r) => !widgets.includes(r));
        const next = pdf.context.obj([...rest, ...widgets]);
        p.node.set(l.PDFName.of('Annots'), next);
        p.node.delete(l.PDFName.of('Tabs'));
      },
      [page],
    );
  }

  private async run(label: string, fn: (pdf: PDFDocument, lib: PdfLib) => Promise<void> | void, resetPages: number[] = []): Promise<void> {
    try {
      await this.objects.run(label, fn, { resetPages });
    } catch (e) {
      showToast(`Couldn't change the field: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }
}

/**
 * Removes a field and its widgets. (pdf-lib's removeField deletes the widget objects but can
 * leave them listed in the page's /Annots, which breaks the file.)
 */
export function deleteField(pdf: PDFDocument, field: PDFField): void {
  const widgets = new Set(field.acroField.getWidgets().map((w) => w.dict));
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      if (widgets.has(pdf.context.lookup(annots.get(i)) as never)) annots.remove(i);
    }
  }
  pdf.getForm().removeField(field);
}

function typeOf(lib: PdfLib, f: PDFField): FieldType | null {
  if (f instanceof lib.PDFTextField) return f.isMultiline() ? 'multiline' : 'text';
  if (f instanceof lib.PDFDropdown) return 'dropdown';
  if (f instanceof lib.PDFOptionList) return 'list';
  if (f instanceof lib.PDFCheckBox) return 'checkbox';
  if (f instanceof lib.PDFRadioGroup) return 'radio';
  if (f instanceof lib.PDFSignature) return 'signature';
  return null;
}

function specOf(lib: PdfLib, f: PDFField, type: FieldType, info: FieldInfo): FieldSpec {
  const s: FieldSpec = { type, name: f.getName(), required: f.isRequired(), readOnly: f.isReadOnly() };
  if (f instanceof lib.PDFTextField) {
    s.value = f.getText() ?? undefined;
    s.maxLength = f.getMaxLength() ?? undefined;
    s.comb = f.isCombed();
  } else if (f instanceof lib.PDFDropdown || f instanceof lib.PDFOptionList) {
    s.options = f.getOptions();
    if (f instanceof lib.PDFOptionList) s.multiselect = f.isMultiselect();
  } else if (f instanceof lib.PDFCheckBox) {
    s.checked = f.isChecked();
  } else if (f instanceof lib.PDFRadioGroup) {
    s.value = info.value ?? undefined;
    s.checked = f.getSelected() === info.value;
  }
  return s;
}

function applySpec(lib: PdfLib, f: PDFField, s: FieldSpec): void {
  if (s.name !== f.getName()) f.acroField.setPartialName(s.name.slice(s.name.lastIndexOf('.') + 1));
  const flag = (on: boolean | undefined, yes: () => void, no: () => void) => (on ? yes() : no());
  flag(s.required, () => f.enableRequired(), () => f.disableRequired());
  flag(s.readOnly, () => f.enableReadOnly(), () => f.disableReadOnly());
  if (f instanceof lib.PDFTextField) {
    // New value first: a shorter maximum length is checked against the current text.
    f.removeMaxLength();
    f.disableCombing();
    f.setText(s.value ?? '');
    if (s.maxLength) f.setMaxLength(s.maxLength);
    if (s.comb) f.enableCombing();
  } else if (f instanceof lib.PDFDropdown) {
    f.setOptions(s.options ?? []);
  } else if (f instanceof lib.PDFOptionList) {
    f.setOptions(s.options ?? []);
    flag(s.multiselect, () => f.enableMultiselect(), () => f.disableMultiselect());
  } else if (f instanceof lib.PDFCheckBox) {
    flag(s.checked, () => f.check(), () => f.uncheck());
  }
}

/** Custom tab order: the page's fields with Move up / Move down. */
function openTabOrderDialog(fields: FieldInfo[]): Promise<FieldInfo[] | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog taborder-dialog';
  dlg.setAttribute('aria-labelledby', 'taborder-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="taborder-t">Tab order</h2>
      <p class="muted small">Fields are visited in this order when someone presses Tab.</p>
      <ol class="taborder-list"></ol>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Save order</button>
      </div>
    </form>`;
  const list = dlg.querySelector('ol')!;
  let order = [...fields];
  const render = () => {
    list.replaceChildren();
    order.forEach((f, i) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = f.kind === 'radio' && f.value ? `${f.name}: ${f.value}` : f.name;
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'icon-btn sm';
      up.textContent = '↑';
      up.setAttribute('aria-label', 'Move up');
      up.disabled = i === 0;
      up.addEventListener('click', () => {
        [order[i - 1], order[i]] = [order[i], order[i - 1]];
        render();
        list.children[i - 1]?.querySelector<HTMLButtonElement>('[aria-label="Move up"]')?.focus();
      });
      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'icon-btn sm';
      down.textContent = '↓';
      down.setAttribute('aria-label', 'Move down');
      down.disabled = i === order.length - 1;
      down.addEventListener('click', () => {
        [order[i + 1], order[i]] = [order[i], order[i + 1]];
        render();
      });
      li.append(name, up, down);
      list.append(li);
    });
  };
  render();
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: FieldInfo[] | null) => {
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
      done(order);
    });
    dlg.showModal();
  });
}

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
