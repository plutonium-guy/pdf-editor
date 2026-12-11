/**
 * "Edit text" tool: click a line of existing text to edit it in place, with a small style bar
 * (font, size, colour, bold, italic). Commits through ContentStore (undoable).
 */
import type { Engine } from '../../engine/client';
import type { EngineError, TextEdit, TextObjInfo } from '../../engine/protocol';
import type { ContentStore } from '../../edit/content';
import type { FontLibrary } from '../../edit/fonts';
import type { Viewer } from '../viewer';
import type { AnnotateTools } from './tools';
import { SWATCHES } from './tools';
import { confirmDialog } from '../confirm-dialog';
import { showToast } from '../toast';

const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];

interface Editing {
  page: number;
  info: TextObjInfo;
  box: HTMLElement;
  input: HTMLInputElement;
  style: Omit<TextEdit, 'text'>;
  done: boolean;
}

export class EditTextLayer {
  private editing: Editing | null = null;
  private hover: HTMLElement | null = null;
  private hoverBusy = false;
  /** Font → bundled family the user already accepted as its replacement (this session). */
  private replacements = new Map<string, string>();

  constructor(
    private viewer: Viewer,
    private tools: AnnotateTools,
    private engine: () => Engine | null,
    private content: () => ContentStore | null,
    private fonts: FontLibrary,
    private active: () => boolean,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => void this.down(e), true);
    el.addEventListener('pointermove', (e) => void this.move(e));
    tools.onChange(() => {
      if (!this.on) this.close();
      this.clearHover();
    });
  }

  private get on(): boolean {
    return this.active() && this.tools.tool === 'edittext' && !!this.content();
  }

  private pageAt(e: PointerEvent): number | null {
    const slot = (e.target as Element | null)?.closest?.('.page-slot') as HTMLElement | null;
    return slot ? Number(slot.dataset.page) : null;
  }

  private async move(e: PointerEvent): Promise<void> {
    if (!this.on || this.editing || this.hoverBusy) return;
    const page = this.pageAt(e);
    const eng = this.engine();
    if (page === null || !eng) return this.clearHover();
    this.hoverBusy = true;
    try {
      const hit = await eng.textObjectAt(page, this.viewer.clientToPage(page, e.clientX, e.clientY));
      this.clearHover();
      if (hit && !this.editing) {
        this.hover = document.createElement('div');
        this.hover.className = 'edittext-hover';
        place(this.hover, hit.rect);
        this.viewer.overlay(page).append(this.hover);
      }
    } finally {
      this.hoverBusy = false;
    }
  }

  private clearHover(): void {
    this.hover?.remove();
    this.hover = null;
  }

  private async down(e: PointerEvent): Promise<void> {
    if (!this.on || e.button !== 0) return;
    if (this.editing?.box.contains(e.target as Node)) return;
    const page = this.pageAt(e);
    const eng = this.engine();
    if (page === null || !eng) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.editing) await this.commit();
    const at = this.viewer.clientToPage(page, e.clientX, e.clientY);
    const hit = await eng.textObjectAt(page, at);
    if (!hit) {
      const any = (await eng.textObjects(page)).some((o) => o.editable);
      showToast(any ? 'Click on a line of text to edit it.' : 'This page has no editable text (it may be a scan).');
      return;
    }
    this.open(page, hit);
  }

  private open(page: number, info: TextObjInfo): void {
    this.clearHover();
    const box = document.createElement('div');
    box.className = 'edittext-box';
    // Room for ascenders/descenders: the glyph box is tighter than the line.
    const h = Math.max(info.rect[3], info.size * 1.3);
    place(box, [info.rect[0] - 2, info.rect[1] - (h - info.rect[3]) / 2, Math.max(info.rect[2], 60) + 4, h]);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'edittext-input';
    input.value = info.text;
    input.setAttribute('aria-label', 'Edit text');
    input.spellcheck = false;
    const ed: Editing = { page, info, box, input, style: {}, done: false };
    this.editing = ed;
    this.applyPreview(ed);
    box.append(input, this.styleBar(ed));
    this.viewer.overlay(page).append(box);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    box.addEventListener('focusout', (e) => {
      if (!box.contains(e.relatedTarget as Node | null) && !document.querySelector('dialog[open]')) void this.commit();
    });
    input.focus();
    input.select();
  }

  private styleBar(ed: Editing): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'edittext-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Text style');
    // Buttons keep focus in the text field.
    bar.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault();
    });
    const family = document.createElement('select');
    family.setAttribute('aria-label', 'Font');
    family.append(new Option(`${ed.info.font} (original)`, ''));
    void this.fonts.families().then((list) => {
      for (const f of list.filter((x) => x.category !== 'script')) family.append(new Option(f.family, f.family));
    });
    family.addEventListener('change', () => {
      ed.style.fontFamily = family.value || undefined;
      this.applyPreview(ed);
      ed.input.focus();
    });
    const size = document.createElement('select');
    size.setAttribute('aria-label', 'Font size');
    const cur = Math.round(ed.info.size);
    for (const s of [...new Set([...SIZES, cur])].sort((a, b) => a - b)) size.append(new Option(`${s}`, String(s)));
    size.value = String(cur);
    size.addEventListener('change', () => {
      ed.style.size = Number(size.value);
      this.applyPreview(ed);
      ed.input.focus();
    });
    bar.append(family, size);
    for (const [name, color] of SWATCHES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch sm';
      b.style.setProperty('--c', color);
      b.title = name;
      b.setAttribute('aria-label', name);
      b.addEventListener('click', () => {
        ed.style.color = color;
        this.applyPreview(ed);
      });
      bar.append(b);
    }
    for (const [key, label, short] of [['bold', 'Bold', 'B'], ['italic', 'Italic', 'I']] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `style-${key}`;
      b.textContent = short;
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-pressed', String(ed.info[key]));
      b.addEventListener('click', () => {
        const on = !(ed.style[key] ?? ed.info[key]);
        ed.style[key] = on;
        b.setAttribute('aria-pressed', String(on));
        this.applyPreview(ed);
      });
      bar.append(b);
    }
    return bar;
  }

  private applyPreview(ed: Editing): void {
    const s = ed.input.style;
    s.fontSize = `calc(${ed.style.size ?? ed.info.size} * var(--s) * 1px)`;
    s.color = ed.style.color ?? ed.info.color;
    s.fontWeight = (ed.style.bold ?? ed.info.bold) ? '700' : '400';
    s.fontStyle = (ed.style.italic ?? ed.info.italic) ? 'italic' : 'normal';
    const fam = ed.style.fontFamily ?? ed.info.closest;
    s.fontFamily = /mono/i.test(fam) ? 'ui-monospace, Menlo, monospace' : /serif/i.test(fam) && !/sans/i.test(fam) ? 'Georgia, serif' : 'Arial, Helvetica, sans-serif';
  }

  /** Closes `ed` (default: the open editor) — never a newer one opened meanwhile. */
  private close(ed = this.editing): void {
    if (!ed) return;
    ed.done = true;
    if (this.editing === ed) this.editing = null;
    ed.box.remove();
  }

  private async commit(): Promise<void> {
    const ed = this.editing;
    if (!ed || ed.done) return;
    ed.done = true;
    const text = ed.input.value;
    const changed = text !== ed.info.text || Object.values(ed.style).some((v) => v !== undefined);
    if (!changed) return this.close(ed);
    const edit: TextEdit = { text, ...ed.style };
    // A remembered replacement for this font applies straight away.
    const remembered = this.replacements.get(ed.info.font);
    if (remembered && !edit.fontFamily) edit.fontFamily = remembered;
    try {
      await this.attempt(ed, edit);
    } catch (err) {
      showToast(`Couldn't edit the text: ${(err as EngineError).message ?? err}`, 'error');
    }
    this.close(ed);
  }

  /**
   * Runs the edit, resolving the engine's refusals with the user: a font without the typed
   * characters (offer a similar bundled font), or an edit that would reflow other lines
   * (confirm). Returns when done or cancelled; the page is untouched unless an edit applied.
   */
  private async attempt(ed: Editing, edit: TextEdit): Promise<void> {
    for (;;) {
      try {
        return await this.run(ed, edit);
      } catch (err) {
        const e = err as EngineError;
        if (e.code === 'missing_glyphs' && !edit.fontFamily) {
          const chars = e.message.replace(/^the font has no /, '');
          const shown = [...chars].map((c) => (c === ' ' ? 'space' : c)).join(', ');
          const family = ed.info.closest;
          const ok = await confirmDialog({
            title: `${ed.info.font} has no “${shown}”`,
            body: 'The font embedded in this PDF can’t show these characters. Use a similar bundled font for this line?',
            confirm: `Use ${family}`,
          });
          if (!ok) return;
          this.replacements.set(ed.info.font, family);
          edit = { ...edit, fontFamily: family };
        } else if (e.code === 'layout_changed' && !edit.allowReflow) {
          const n = Number(e.message) || 1;
          const ok = await confirmDialog({
            title: 'Other lines will change spacing',
            body: `This page uses text spacing the editor can’t keep, so editing this line also changes the spacing of ${n} other line${n === 1 ? '' : 's'} on the page. You can undo it.`,
            confirm: 'Edit anyway',
          });
          if (!ok) return;
          edit = { ...edit, allowReflow: true };
        } else throw err;
      }
    }
  }

  /** Loads any font the edit needs, then edits through the store (one undo step). */
  private async run(ed: Editing, edit: TextEdit): Promise<void> {
    const eng = this.engine();
    const store = this.content();
    if (!eng || !store) return;
    const styleChange = (edit.bold !== undefined && edit.bold !== ed.info.bold) || (edit.italic !== undefined && edit.italic !== ed.info.italic);
    const family = edit.fontFamily ?? (styleChange ? ed.info.closest : undefined);
    if (family) {
      await this.fonts.ensure(eng, family, edit.bold ?? ed.info.bold, edit.italic ?? ed.info.italic);
      edit = { ...edit, fontFamily: family };
    }
    await store.editText(ed.page, ed.info.index, edit);
  }
}

function place(el: HTMLElement, [x, y, w, h]: [number, number, number, number]): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
