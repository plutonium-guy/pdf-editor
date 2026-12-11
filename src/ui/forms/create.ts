/**
 * Creating form fields (Forms tab → Add field): draw the field's box on the page (or click,
 * for checkboxes and radio buttons), name it, and it is written with pdf-lib as one undoable
 * step. The Forms tab's controls then fill it like any other field.
 */
import type { PDFDocument, PDFPage } from 'pdf-lib';
import type { App } from '../app';
import type { Viewer } from '../viewer';
import type { ObjectEdits, PdfLib } from '../../edit/objects';
import type { Point, Rect } from '../../engine/protocol';
import { FIELD_LABEL, openFieldDialog, type FieldSpec, type FieldType } from './field-dialog';
import { showToast } from '../toast';

const MIN = 6;
const BOX = 16;

export class FieldCreator {
  private type: FieldType | null = null;
  private drag: { page: number; start: Point; cur: Point; el: HTMLElement } | null = null;

  constructor(
    private app: App,
    private viewer: Viewer,
    private objects: ObjectEdits,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => this.down(e), true);
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', () => void this.up());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.type) this.stop();
    });
    app.ribbon.onChange(() => this.stop());
  }

  get active(): FieldType | null {
    return this.type;
  }

  /** Next drag on a page creates a field of `type`. */
  start(type: FieldType): void {
    this.type = type;
    this.viewer.el.dataset.drawTool = 'field';
    showToast(type === 'checkbox' || type === 'radio' ? `Click where the ${FIELD_LABEL[type].toLowerCase()} goes.` : `Drag a box where the ${FIELD_LABEL[type].toLowerCase()} field goes.`);
  }

  stop(): void {
    this.type = null;
    this.drag?.el.remove();
    this.drag = null;
    if (this.viewer.el.dataset.drawTool === 'field') this.viewer.el.dataset.drawTool = '';
  }

  private down(e: PointerEvent): void {
    if (!this.type || e.button !== 0 || this.app.ribbon.activeTab !== 'forms') return;
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    if (!slot) return;
    e.preventDefault();
    e.stopPropagation();
    const page = Number(slot.dataset.page);
    const p = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const el = document.createElement('div');
    el.className = 'field-preview';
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
    const type = this.type;
    if (!d || !type) return;
    this.drag = null;
    let r = box(d.start, d.cur);
    if (r[2] < MIN || r[3] < MIN) {
      if (type !== 'checkbox' && type !== 'radio') return d.el.remove();
      r = [d.start[0] - BOX / 2, d.start[1] - BOX / 2, BOX, BOX];
      place(d.el, r);
    }
    this.stop();
    try {
      await this.create(type, d.page, r);
    } catch (err) {
      showToast(`Couldn't add the field: ${(err as { message?: string }).message ?? err}`, 'error');
    } finally {
      d.el.remove();
    }
  }

  private async create(type: FieldType, page: number, rect: Rect): Promise<void> {
    const lib = await this.objects.load();
    const names = await this.fieldNames(lib);
    const n = [...names.keys()].filter((k) => k.startsWith(`${FIELD_LABEL[type]} `)).length + 1;
    const spec = await openFieldDialog(type, type === 'radio' ? 'Choice 1' : `${FIELD_LABEL[type]} ${n}`, async (s) => {
      const existing = names.get(s.name);
      if (!existing) return null;
      if (type === 'radio' && existing === 'radio') return null; // another button in the group
      return `A field named “${s.name}” already exists.`;
    });
    if (!spec) return;
    const at = await this.objects.pdfRect(page, rect);
    await this.objects.run(`Add ${FIELD_LABEL[type].toLowerCase()} field`, (pdf, l) => addField(pdf, l, pdf.getPage(page), spec, at));
  }

  /** Existing field names → kind ('radio' or other). */
  private async fieldNames(lib: PdfLib): Promise<Map<string, string>> {
    const e = await this.app.getEngine();
    const pdf = await lib.PDFDocument.load(await e.exportBytes(), { updateMetadata: false }).catch(() => null);
    const out = new Map<string, string>();
    for (const f of pdf?.getForm().getFields() ?? []) out.set(f.getName(), f instanceof lib.PDFRadioGroup ? 'radio' : 'other');
    return out;
  }
}

/** Writes one field (pdf-lib), rotated with the page so it reads upright. */
export function addField(pdf: PDFDocument, lib: PdfLib, page: PDFPage, s: FieldSpec, at: { x: number; y: number; width: number; height: number }): void {
  const form = pdf.getForm();
  const angle = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const look = { ...unrotate(at, angle), rotate: lib.degrees(angle), borderWidth: 1, borderColor: lib.rgb(0.55, 0.58, 0.65), backgroundColor: lib.rgb(1, 1, 1) };
  const common = (f: { enableRequired(): void; enableReadOnly(): void }) => {
    if (s.required) f.enableRequired();
    if (s.readOnly) f.enableReadOnly();
  };
  switch (s.type) {
    case 'text':
    case 'multiline': {
      const f = form.createTextField(s.name);
      if (s.type === 'multiline') f.enableMultiline();
      if (s.maxLength) f.setMaxLength(s.maxLength);
      if (s.comb) f.enableCombing();
      f.addToPage(page, look);
      // After placing: setting text only marks it for the reader to draw (any script).
      if (s.value) f.setText(s.value);
      common(f);
      break;
    }
    case 'dropdown': {
      const f = form.createDropdown(s.name);
      f.addToPage(page, look);
      f.addOptions(s.options ?? []);
      common(f);
      break;
    }
    case 'list': {
      const f = form.createOptionList(s.name);
      if (s.multiselect) f.enableMultiselect();
      f.addToPage(page, look);
      f.addOptions(s.options ?? []);
      common(f);
      break;
    }
    case 'checkbox': {
      const f = form.createCheckBox(s.name);
      f.addToPage(page, look);
      if (s.checked) f.check();
      common(f);
      break;
    }
    case 'radio': {
      const existing = form.getFieldMaybe(s.name);
      const g = existing instanceof lib.PDFRadioGroup ? existing : form.createRadioGroup(s.name);
      g.addOptionToPage(s.value ?? 'Choice', page, look);
      if (s.checked) g.select(s.value ?? 'Choice');
      common(g);
      break;
    }
    case 'signature': {
      // pdf-lib has no signature-field builder: write the widget/field dictionary directly.
      const ctx = pdf.context;
      const { x, y, width, height } = at;
      const ref = ctx.register(
        ctx.obj({
          Type: 'Annot',
          Subtype: 'Widget',
          FT: 'Sig',
          T: lib.PDFHexString.fromText(s.name),
          Rect: [x, y, x + width, y + height],
          F: 4,
          P: page.ref,
          MK: { BC: [0.55, 0.58, 0.65], R: angle },
        }),
      );
      page.node.addAnnot(ref);
      form.acroForm.addField(ref);
      break;
    }
  }
}

/**
 * pdf-lib treats a rotated widget's box as given in the rotated frame and transforms it
 * (rotateRectangle); this is the inverse, so the widget lands exactly on `r` (user space).
 */
export function unrotate(r: { x: number; y: number; width: number; height: number }, angle: 0 | 90 | 180 | 270) {
  const { x, y, width: w, height: h } = r;
  if (angle === 90) return { x: x + w, y, width: h, height: w };
  if (angle === 180) return { x: x + w, y: y + h, width: w, height: h };
  if (angle === 270) return { x, y: y + h, width: h, height: w };
  return { x, y, width: w, height: h };
}

const box = (a: Point, b: Point): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
