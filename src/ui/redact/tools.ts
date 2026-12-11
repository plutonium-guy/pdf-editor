/**
 * Redact tab: marking modes (area / text), "Mark search matches", "Apply redactions", and a
 * review list of marks in the right panel.
 */
import type { App } from '../app';
import type { Viewer } from '../viewer';
import type { Mark, RedactionMarks } from '../../edit/redactions';
import { icon } from '../icons';
import { isTyping } from '../annotate/tools';

export type RedactMode = 'area' | 'text' | null;

const SOURCE_LABEL: Record<Mark['source'], string> = { area: 'Area', text: 'Text', search: 'Search match' };

export class RedactTools {
  mode: RedactMode = 'area';
  readonly review: HTMLElement;
  private listeners: (() => void)[] = [];
  /** Set by the marking layer / apply logic. */
  onMarkSearch: () => void = () => {};
  onApply: () => void = () => {};
  onReveal: (mark: Mark) => void = () => {};

  constructor(
    private app: App,
    private viewer: Viewer,
    private marks: () => RedactionMarks | null,
  ) {
    this.review = document.createElement('section');
    this.review.className = 'redact-review';
    this.review.setAttribute('aria-label', 'Redaction marks');
    this.review.hidden = true;
    app.rightPanel.append(this.review);
    app.ribbon.setTools('redact', [
      { id: 'redact-area', label: 'Mark area', icon: 'square', shortcut: 'M', showLabel: true, onSelect: () => this.setMode('area') },
      { id: 'redact-text', label: 'Mark text', icon: 'strikeout', shortcut: 'X', showLabel: true, onSelect: () => this.setMode('text') },
      { id: 'redact-search', label: 'Mark search matches', icon: 'search', showLabel: true, onSelect: () => this.onMarkSearch() },
      'separator',
      { id: 'redact-apply', label: 'Apply redactions', icon: 'lock', showLabel: true, onSelect: () => this.onApply() },
    ]);
    app.ribbon.enableTab('redact');
    app.ribbon.onChange(() => this.sync());
    window.addEventListener('keydown', (e) => {
      if (!this.active || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'm') this.setMode('area');
      else if (k === 'x') this.setMode('text');
      else return;
      e.preventDefault();
    });
  }

  get active(): boolean {
    return this.app.ribbon.activeTab === 'redact' && !!this.app.doc;
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  setMode(m: RedactMode): void {
    this.mode = m;
    this.sync();
    this.listeners.forEach((l) => l());
  }

  /** Re-renders toolbar state and the review list (tab change, marks change, doc change). */
  sync(): void {
    const on = this.active;
    this.app.rightPanel.dataset.mode = on ? 'redact' : '';
    this.review.hidden = !on;
    if (!on) return;
    const bar = this.app.ribbon.toolbarEl;
    bar.querySelector(`[data-tool="redact-area"]`)?.setAttribute('aria-pressed', String(this.mode === 'area'));
    bar.querySelector(`[data-tool="redact-text"]`)?.setAttribute('aria-pressed', String(this.mode === 'text'));
    const apply = bar.querySelector<HTMLButtonElement>('[data-tool="redact-apply"]');
    const n = this.marks()?.count ?? 0;
    if (apply) {
      apply.disabled = n === 0;
      apply.classList.add('danger');
      apply.querySelector('span')!.textContent = n ? `Apply redactions (${n})` : 'Apply redactions';
    }
    this.renderReview();
  }

  private renderReview(): void {
    const marks = this.marks()?.list() ?? [];
    this.review.replaceChildren();
    const h = document.createElement('h3');
    h.className = 'panel-title';
    h.textContent = 'Redactions';
    this.review.append(h);
    if (!marks.length) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'Nothing marked yet. Drag over an area or text, or mark every search match. Nothing changes in the PDF until you apply.';
      this.review.append(p);
      return;
    }
    const byPage = new Map<number, Mark[]>();
    for (const m of marks) byPage.set(m.page, [...(byPage.get(m.page) ?? []), m]);
    for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
      const g = document.createElement('div');
      g.className = 'redact-group';
      const t = document.createElement('div');
      t.className = 'redact-page small muted';
      t.textContent = `Page ${page + 1}`;
      const ul = document.createElement('ul');
      ul.className = 'redact-list';
      byPage.get(page)!.forEach((m) => {
        const li = document.createElement('li');
        const reveal = document.createElement('button');
        reveal.type = 'button';
        reveal.className = 'redact-item';
        reveal.textContent = SOURCE_LABEL[m.source] + (m.rects.length > 1 ? ` · ${m.rects.length} lines` : '');
        reveal.addEventListener('click', () => this.onReveal(m));
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'icon-btn sm';
        del.innerHTML = icon('close', 14);
        del.setAttribute('aria-label', `Remove ${SOURCE_LABEL[m.source].toLowerCase()} mark on page ${page + 1}`);
        del.title = 'Remove mark';
        del.addEventListener('click', () => void this.marks()?.remove(m.id));
        li.append(reveal, del);
        ul.append(li);
      });
      g.append(t, ul);
      this.review.append(g);
    }
  }

  /** Scrolls to a mark's page (used by the review list). */
  reveal(m: Mark): void {
    this.viewer.goTo(m.page);
  }
}
