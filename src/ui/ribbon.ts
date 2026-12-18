import { icon } from './icons';

export type TabId = 'view' | 'annotate' | 'sign' | 'forms' | 'pages' | 'redact';

export interface ToolDef {
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  /** Shown with the icon; otherwise icon-only with tooltip. */
  showLabel?: boolean;
  /** Label under the icon on wide screens, when `label` is too long for that. */
  short?: string;
  onSelect(): void;
}

/** Arbitrary element placed in the toolbar (e.g. zoom % field). */
export interface ToolWidget {
  id: string;
  el: HTMLElement;
}

export type ToolItem = ToolDef | ToolWidget | 'separator';

const TABS: { id: TabId; label: string }[] = [
  { id: 'view', label: 'View' },
  { id: 'annotate', label: 'Annotate' },
  { id: 'sign', label: 'Sign' },
  { id: 'forms', label: 'Forms' },
  { id: 'pages', label: 'Pages' },
  { id: 'redact', label: 'Redact' },
];

/** Task tabs in the top bar plus the contextual toolbar row beneath. */
export class Ribbon {
  readonly tabsEl: HTMLElement;
  readonly toolbarEl: HTMLElement;
  private active: TabId = 'view';
  private tools = new Map<TabId, ToolItem[]>();
  private enabled = new Set<TabId>(['view']);
  private listeners: ((t: TabId) => void)[] = [];

  constructor() {
    this.tabsEl = document.createElement('nav');
    this.tabsEl.className = 'tabs';
    this.tabsEl.setAttribute('role', 'tablist');
    this.tabsEl.setAttribute('aria-label', 'Tools');
    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'toolbar';
    this.toolbarEl.setAttribute('role', 'toolbar');
    this.toolbarEl.id = 'toolbar';
    for (const t of TABS) {
      const b = document.createElement('button');
      b.className = 'tab';
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.dataset.tab = t.id;
      b.textContent = t.label;
      b.setAttribute('aria-controls', 'toolbar');
      b.addEventListener('click', () => this.select(t.id));
      this.tabsEl.append(b);
    }
    this.tabsEl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const ids = TABS.map((t) => t.id).filter((id) => this.enabled.has(id));
      const i = ids.indexOf(this.active);
      const next = ids[(i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      this.select(next);
      this.tabsEl.querySelector<HTMLElement>(`[data-tab=${next}]`)?.focus();
    });
    this.sync();
  }

  get activeTab(): TabId {
    return this.active;
  }

  /** Tabs other than View stay disabled ("Coming soon") until a plan enables them. */
  enableTab(tab: TabId): void {
    this.enabled.add(tab);
    this.sync();
  }

  setTools(tab: TabId, tools: ToolItem[]): void {
    this.tools.set(tab, tools);
    if (tab === this.active) this.renderTools();
  }

  select(tab: TabId): void {
    if (!this.enabled.has(tab) || tab === this.active) return;
    this.active = tab;
    this.sync();
    this.listeners.forEach((l) => l(tab));
  }

  onChange(cb: (t: TabId) => void): void {
    this.listeners.push(cb);
  }

  /** Marks a tool button pressed/unpressed (for toggles and modes). */
  setPressed(toolId: string, pressed: boolean): void {
    this.toolbarEl.querySelector(`[data-tool="${toolId}"]`)?.setAttribute('aria-pressed', String(pressed));
  }

  private sync(): void {
    for (const b of this.tabsEl.querySelectorAll<HTMLButtonElement>('.tab')) {
      const id = b.dataset.tab as TabId;
      const on = id === this.active;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      b.disabled = !this.enabled.has(id);
      b.title = b.disabled ? 'Coming soon' : '';
    }
    this.renderTools();
  }

  private renderTools(): void {
    this.toolbarEl.replaceChildren();
    for (const t of this.tools.get(this.active) ?? []) {
      if (t === 'separator') {
        const s = document.createElement('span');
        s.className = 'tool-sep';
        this.toolbarEl.append(s);
      } else if ('el' in t) {
        this.toolbarEl.append(t.el);
      } else {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tool' + (t.showLabel ? ' with-label' : '');
        b.dataset.tool = t.id;
        const tip = t.shortcut ? `${t.label} (${t.shortcut})` : t.label;
        b.title = tip;
        b.setAttribute('aria-label', t.label);
        // Wide screens show every tool's name under its icon (see .tool-label in styles.css).
        b.innerHTML = `${icon(t.icon)}<span class="tool-label" aria-hidden="true">${t.short ?? t.label}</span>`;
        b.addEventListener('click', () => t.onSelect());
        this.toolbarEl.append(b);
      }
    }
  }
}
