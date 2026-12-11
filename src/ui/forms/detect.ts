/** "Detect fields": shows proposed fields; the user unticks any they don't want and adds the rest. */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import type { ObjectEdits } from '../../edit/objects';
import type { FieldCandidate, Rect } from '../../engine/protocol';
import { addField } from './create';
import { showToast } from '../toast';

/** Documents up to this many pages are scanned whole; longer ones around the current page. */
const WHOLE = 50;

interface Proposal extends FieldCandidate {
  page: number;
  use: boolean;
  el: HTMLElement;
}

export class FieldDetector {
  private proposals: Proposal[] = [];
  private bar: HTMLElement | null = null;

  constructor(
    private app: App,
    private viewer: Viewer,
    private objects: ObjectEdits,
  ) {
    app.ribbon.onChange(() => this.clear());
    app.on('docChanged', () => this.clear());
    app.on('docClosed', () => this.clear());
  }

  async run(): Promise<void> {
    this.clear();
    const e = await this.app.getEngine();
    const n = this.viewer.pageCount;
    const cur = this.viewer.currentPage();
    const pages = n <= WHOLE ? [...Array(n).keys()] : [...Array(5).keys()].map((k) => cur - 2 + k).filter((p) => p >= 0 && p < n);
    for (const page of pages) {
      for (const c of await e.detectFields(page)) {
        const el = document.createElement('label');
        el.className = `detect-box detect-${c.kind}`;
        place(el, c.rect);
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = true;
        box.setAttribute('aria-label', 'Use this field');
        el.append(box);
        const p: Proposal = { ...c, page, use: true, el };
        box.addEventListener('change', () => {
          p.use = box.checked;
          el.classList.toggle('off', !box.checked);
          this.syncBar();
        });
        this.viewer.overlay(page).append(el);
        this.proposals.push(p);
      }
    }
    if (!this.proposals.length) {
      showToast('No new fields found.');
      return;
    }
    this.bar = document.createElement('div');
    this.bar.className = 'detect-bar';
    this.bar.innerHTML = '<span class="small"></span><button type="button" class="btn" data-v="cancel">Cancel</button><button type="button" class="btn primary" data-v="add"></button>';
    this.bar.querySelector('[data-v=cancel]')!.addEventListener('click', () => this.clear());
    this.bar.querySelector('[data-v=add]')!.addEventListener('click', () => void this.accept());
    this.app.canvasArea.append(this.bar);
    this.syncBar();
  }

  private syncBar(): void {
    if (!this.bar) return;
    const n = this.proposals.filter((p) => p.use).length;
    this.bar.querySelector('span')!.textContent = `Found ${this.proposals.length} possible field${this.proposals.length === 1 ? '' : 's'}. Untick any you don't want.`;
    const add = this.bar.querySelector<HTMLButtonElement>('[data-v=add]')!;
    add.textContent = `Add ${n} field${n === 1 ? '' : 's'}`;
    add.disabled = n === 0;
  }

  private clear(): void {
    for (const p of this.proposals) p.el.remove();
    this.proposals = [];
    this.bar?.remove();
    this.bar = null;
  }

  private async accept(): Promise<void> {
    const chosen = this.proposals.filter((p) => p.use);
    this.clear();
    if (!chosen.length) return;
    const rects = await Promise.all(chosen.map((p) => this.objects.pdfRect(p.page, p.rect)));
    try {
      await this.objects.run(`Add ${chosen.length} detected field${chosen.length === 1 ? '' : 's'}`, (pdf, lib) => {
        const names = new Set(pdf.getForm().getFields().map((f) => f.getName()));
        const next = (base: string) => {
          let i = 1;
          while (names.has(`${base} ${i}`)) i++;
          names.add(`${base} ${i}`);
          return `${base} ${i}`;
        };
        chosen.forEach((p, k) => {
          const type = p.kind === 'checkbox' ? 'checkbox' : 'text';
          addField(pdf, lib, pdf.getPage(p.page), { type, name: next(type === 'checkbox' ? 'Checkbox' : 'Text') }, rects[k]);
        });
      });
    } catch (e) {
      showToast(`Couldn't add the fields: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }
}

function place(el: HTMLElement, [x, y, w, h]: Rect): void {
  el.style.left = `calc(${x} * var(--s) * 1px)`;
  el.style.top = `calc(${y} * var(--s) * 1px)`;
  el.style.width = `calc(${w} * var(--s) * 1px)`;
  el.style.height = `calc(${h} * var(--s) * 1px)`;
}
