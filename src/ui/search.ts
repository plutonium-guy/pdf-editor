import type { Engine } from '../engine/client';
import type { Hit, OutlineItem } from '../engine/protocol';
import { icon } from './icons';
import type { Viewer } from './viewer';

/** Typing searches automatically from this many characters; shorter queries wait for Enter. */
export const AUTO_SEARCH_MIN = 2;

/** "3 of 12", "5 of 1000+", "No results", or "" when the box is empty. */
export function formatCount(query: string, index: number, total: number, truncated: boolean): string {
  if (!query) return '';
  if (!total) return 'No results';
  return `${index + 1} of ${total}${truncated ? '+' : ''}`;
}

/**
 * ⌘F search bar over the canvas, hit highlights in page overlays, and the Results list.
 * Search runs in the worker; typing is debounced.
 */
export class Search {
  readonly bar: HTMLElement;
  readonly resultsEl: HTMLElement;
  private input: HTMLInputElement;
  private countEl: HTMLElement;
  private caseBtn: HTMLButtonElement;
  private hits: Hit[] = [];
  private truncated = false;
  /** Query the current hits belong to (Enter re-runs when the box changed). */
  private ranQuery = '';
  private index = -1;
  private caseSensitive = false;
  private timer = 0;
  private seq = 0;
  private hitEls: HTMLElement[][] = [];
  onResults: (hits: Hit[]) => void = () => {};
  /** Replaces the current match (`hit`) or, with `hit` null, every match. Resolves after the
   * document changed; the search then runs again. */
  onReplace: (query: string, caseSensitive: boolean, replacement: string, hit: Hit | null, total: number) => Promise<void> = async () => {};

  constructor(private getEngine: () => Promise<Engine>, private viewer: Viewer, container: HTMLElement) {
    this.bar = document.createElement('div');
    this.bar.className = 'searchbar';
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'search');
    this.bar.innerHTML = `
      ${icon('search', 16)}
      <input type="search" aria-label="Search document" placeholder="Find in document" spellcheck="false" />
      <span class="search-count" data-testid="search-count" aria-live="polite"></span>
      <button type="button" class="icon-btn sm" data-act="case" aria-label="Match case" aria-pressed="false" title="Match case"><span class="aa">Aa</span></button>
      <button type="button" class="icon-btn sm" data-act="prev" aria-label="Previous match" title="Previous (⇧Enter)">${icon('chevUp', 16)}</button>
      <button type="button" class="icon-btn sm" data-act="next" aria-label="Next match" title="Next (Enter)">${icon('chevDown', 16)}</button>
      <button type="button" class="icon-btn sm" data-act="replace-toggle" aria-label="Find and replace" aria-expanded="false" title="Find and replace">${icon('editText', 16)}</button>
      <button type="button" class="icon-btn sm" data-act="close" aria-label="Close search" title="Close (Esc)">${icon('close', 16)}</button>
      <div class="replace-row" hidden>
        <input type="text" aria-label="Replace with" placeholder="Replace with" spellcheck="false" />
        <button type="button" class="btn sm" data-act="replace">Replace</button>
        <button type="button" class="btn sm" data-act="replace-all">Replace all</button>
      </div>`;
    container.append(this.bar);
    this.input = this.bar.querySelector('input')!;
    this.countEl = this.bar.querySelector('.search-count')!;
    this.caseBtn = this.bar.querySelector('[data-act=case]')!;
    this.resultsEl = document.createElement('div');
    this.resultsEl.className = 'results-list';

    this.input.addEventListener('input', () => this.schedule());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.input.value !== this.ranQuery) void this.run();
        else this.step(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.bar.querySelector('[data-act=prev]')!.addEventListener('click', () => this.step(-1));
    this.bar.querySelector('[data-act=next]')!.addEventListener('click', () => this.step(1));
    this.bar.querySelector('[data-act=close]')!.addEventListener('click', () => this.close());
    const row = this.bar.querySelector<HTMLElement>('.replace-row')!;
    const toggle = this.bar.querySelector<HTMLElement>('[data-act=replace-toggle]')!;
    const replaceInput = row.querySelector('input')!;
    toggle.addEventListener('click', () => {
      row.hidden = !row.hidden;
      toggle.setAttribute('aria-expanded', String(!row.hidden));
      if (!row.hidden) replaceInput.focus();
    });
    const replace = async (all: boolean) => {
      if (this.input.value !== this.ranQuery) await this.run();
      const hit = all ? null : this.hits[this.index] ?? null;
      if (!this.hits.length || (!all && !hit)) return;
      await this.onReplace(this.ranQuery, this.caseSensitive, replaceInput.value, hit, all ? this.hits.length : 1);
      const keep = this.index;
      await this.run();
      if (!all && this.hits.length) this.goto(Math.min(keep, this.hits.length - 1));
    };
    row.querySelector('[data-act=replace]')!.addEventListener('click', () => void replace(false));
    row.querySelector('[data-act=replace-all]')!.addEventListener('click', () => void replace(true));
    replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void replace(e.metaKey || e.ctrlKey);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.caseBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.caseBtn.setAttribute('aria-pressed', String(this.caseSensitive));
      void this.run();
    });
  }

  open(): void {
    this.bar.hidden = false;
    this.input.focus();
    this.input.select();
  }

  close(): void {
    this.bar.hidden = true;
    this.input.value = '';
    this.ranQuery = '';
    this.setHits([], false);
    this.viewer.el.focus();
  }

  /** Clears results when a new document opens. */
  reset(): void {
    this.seq++;
    this.hits = [];
    this.truncated = false;
    this.ranQuery = '';
    this.index = -1;
    this.hitEls = [];
    this.bar.hidden = true;
    this.input.value = '';
    this.countEl.textContent = '';
    this.resultsEl.replaceChildren();
    this.onResults([]);
  }

  /** The query in the search box and its match-case setting ('' when closed). */
  get query(): { text: string; caseSensitive: boolean } {
    return { text: this.bar.hidden ? '' : this.input.value, caseSensitive: this.caseSensitive };
  }

  lastHits(): Hit[] {
    return this.hits;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.input.value.length < AUTO_SEARCH_MIN) {
      if (!this.input.value) void this.run();
      return;
    }
    this.timer = window.setTimeout(() => void this.run(), 200);
  }

  private async run(): Promise<void> {
    clearTimeout(this.timer);
    const q = this.input.value;
    const my = ++this.seq;
    this.ranQuery = q;
    if (!q) {
      this.setHits([], false);
      return;
    }
    let result;
    try {
      result = await (await this.getEngine()).search(q, this.caseSensitive);
    } catch {
      return; // document closed or engine restarted meanwhile
    }
    if (my !== this.seq) return; // a newer search superseded this one
    this.setHits(result.hits, result.truncated);
    if (result.hits.length) this.goto(0);
  }

  private setHits(hits: Hit[], truncated: boolean): void {
    this.hitEls.flat().forEach((el) => el.remove());
    this.hitEls = [];
    this.hits = hits;
    this.truncated = truncated;
    this.index = -1;
    hits.forEach((h, k) => {
      const overlay = this.viewer.overlay(h.page);
      this.hitEls[k] = h.rects.map(([x, y, w, hgt]) => {
        const d = document.createElement('div');
        d.className = 'search-hit';
        d.style.left = `calc(${x} * var(--s) * 1px)`;
        d.style.top = `calc(${y} * var(--s) * 1px)`;
        d.style.width = `calc(${w} * var(--s) * 1px)`;
        d.style.height = `calc(${hgt} * var(--s) * 1px)`;
        overlay.append(d);
        return d;
      });
    });
    this.renderResults();
    this.updateCount();
    this.onResults(hits);
  }

  private renderResults(): void {
    this.resultsEl.replaceChildren();
    this.hits.forEach((h, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `<span class="r-page"></span><span class="r-n muted small"></span>`;
      b.querySelector('.r-page')!.textContent = `Page ${h.page + 1}`;
      b.querySelector('.r-n')!.textContent = `Match ${k + 1}`;
      b.addEventListener('click', () => this.goto(k));
      this.resultsEl.append(b);
    });
  }

  private updateCount(): void {
    this.countEl.textContent = formatCount(this.ranQuery && this.input.value, this.index, this.hits.length, this.truncated);
  }

  private step(d: number): void {
    if (!this.hits.length) return;
    this.goto((this.index + d + this.hits.length) % this.hits.length);
  }

  private goto(k: number): void {
    this.hitEls[this.index]?.forEach((el) => el.classList.remove('current'));
    this.resultsEl.children[this.index]?.removeAttribute('aria-current');
    this.index = k;
    this.hitEls[k]?.forEach((el) => el.classList.add('current'));
    this.resultsEl.children[k]?.setAttribute('aria-current', 'true');
    const h = this.hits[k];
    if (this.viewer.currentPage() !== h.page) this.viewer.goTo(h.page);
    this.hitEls[k]?.[0]?.scrollIntoView({ block: 'center', inline: 'nearest' });
    this.updateCount();
  }
}

/** Outline (bookmarks) tree; nested items shown expanded. */
export function renderOutline(el: HTMLElement, items: OutlineItem[], onPick: (page: number) => void): void {
  el.replaceChildren();
  const build = (list: OutlineItem[], depth: number): HTMLElement => {
    const ul = document.createElement('ul');
    ul.className = 'outline';
    for (const it of list) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.title || '(untitled)';
      b.style.paddingLeft = `${10 + depth * 14}px`;
      b.disabled = it.page === null;
      if (it.page !== null) b.addEventListener('click', () => onPick(it.page!));
      li.append(b);
      if (it.children.length) li.append(build(it.children, depth + 1));
      ul.append(li);
    }
    return ul;
  };
  el.append(build(items, 0));
}
