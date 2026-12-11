/** Annotate tab: tool buttons, color / width pickers, stamp menu and tool shortcuts. */
import type { Ribbon, ToolItem } from '../ribbon';
import { openStampDialog } from './stamp-dialog';

export type ToolId =
  | 'select' | 'edittext' | 'link' | 'whiteout' | 'highlight' | 'underline' | 'strikeout' | 'ink' | 'rect' | 'ellipse'
  | 'line' | 'arrow' | 'note' | 'text' | 'stamp';

export interface ToolStyle {
  color: string;
  opacity: number;
  width: number;
  fill: string | null;
  fontSize: number;
}

const TOOLS: { id: ToolId; label: string; icon: string; key: string }[] = [
  { id: 'select', label: 'Select', icon: 'cursor', key: 'V' },
  { id: 'edittext', label: 'Edit text', icon: 'editText', key: 'E' },
  { id: 'highlight', label: 'Highlight', icon: 'highlight', key: 'H' },
  { id: 'underline', label: 'Underline', icon: 'underline', key: 'U' },
  { id: 'strikeout', label: 'Strikeout', icon: 'strikeout', key: 'K' },
  { id: 'ink', label: 'Draw', icon: 'pen', key: 'P' },
  { id: 'rect', label: 'Rectangle', icon: 'square', key: 'R' },
  { id: 'whiteout', label: 'Whiteout', icon: 'whiteout', key: 'W' },
  { id: 'ellipse', label: 'Ellipse', icon: 'circle', key: 'O' },
  { id: 'line', label: 'Line', icon: 'line', key: 'L' },
  { id: 'arrow', label: 'Arrow', icon: 'arrow', key: 'A' },
  { id: 'note', label: 'Note', icon: 'note', key: 'N' },
  { id: 'text', label: 'Text box', icon: 'text', key: 'T' },
  { id: 'stamp', label: 'Stamp', icon: 'stamp', key: 'S' },
  { id: 'link', label: 'Link', icon: 'link', key: 'I' },
];

export const SWATCHES: [name: string, color: string][] = [
  ['Yellow', '#ffd400'],
  ['Red', '#e5484d'],
  ['Black', '#17181c'],
  ['Blue', '#3d63ff'],
  ['Green', '#30a46c'],
];

export interface StampDef {
  label: string;
  color: string;
  /** Optional "by …" line. */
  by?: string;
  date?: 'none' | 'date' | 'datetime';
}

const RECENT_KEY = 'pdf-editor.stamps';

export function recentStamps(): StampDef[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberStamp(s: StampDef): void {
  const rest = recentStamps().filter((x) => JSON.stringify(x) !== JSON.stringify(s));
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([s, ...rest].slice(0, 5)));
  } catch {
    // storage full or blocked: recents just aren't kept
  }
}

/** The stamp's text: label, then the optional "by … · date" line. */
export function stampText(s: StampDef, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const parts = [s.by?.trim() ? `by ${s.by.trim()}` : '', s.date === 'date' ? date : s.date === 'datetime' ? `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}` : ''].filter(Boolean);
  return parts.length ? `${s.label}\n${parts.join(' · ')}` : s.label;
}

export const STAMPS: StampDef[] = [
  { label: 'Approved', color: '#30a46c' },
  { label: 'Draft', color: '#3d63ff' },
  { label: 'Confidential', color: '#e5484d' },
  { label: 'Reviewed', color: '#3d63ff' },
  { label: 'Rejected', color: '#e5484d' },
];

export const WIDTHS = [1, 2, 4, 8];

/** Tools whose pointer input is handled outside the drawing layer. */
export const NON_DRAWING = new Set<ToolId>(['select', 'edittext', 'link']);

const MARKUP = new Set<ToolId>(['highlight', 'underline', 'strikeout']);
const STROKED = new Set<ToolId>(['ink', 'rect', 'ellipse', 'line', 'arrow']);

/** Shortcut keys apply when focus is not in a text field. */
export function isTyping(t: EventTarget | null): boolean {
  return !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable=true], [role=dialog], dialog');
}

export class AnnotateTools {
  tool: ToolId = 'select';
  stamp: StampDef = STAMPS[0];
  width = 2;
  fontSize = 14;
  private colors = { markup: '#ffd400', shape: '#e5484d', text: '#17181c' };
  private listeners: ((t: ToolId) => void)[] = [];
  private swatchesEl: HTMLElement;
  private widthEl: HTMLSelectElement;
  private menu: HTMLElement | null = null;
  /** Set by the image tools: opens the file picker. */
  onInsertImage: () => void = () => {};

  constructor(private ribbon: Ribbon) {
    this.swatchesEl = document.createElement('div');
    this.swatchesEl.className = 'swatches';
    this.swatchesEl.setAttribute('role', 'group');
    this.swatchesEl.setAttribute('aria-label', 'Color');
    for (const [name, color] of SWATCHES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.setProperty('--c', color);
      b.title = name;
      b.setAttribute('aria-label', name);
      b.dataset.color = color;
      b.addEventListener('click', () => this.setColor(color));
      this.swatchesEl.append(b);
    }
    this.widthEl = document.createElement('select');
    this.widthEl.className = 'width-select';
    this.widthEl.setAttribute('aria-label', 'Stroke width');
    this.widthEl.title = 'Stroke width';
    for (const w of WIDTHS) this.widthEl.add(new Option(`${w} pt`, String(w), w === this.width, w === this.width));
    this.widthEl.addEventListener('change', () => {
      this.width = Number(this.widthEl.value);
      this.emit();
    });

    const items: ToolItem[] = TOOLS.map((t) => ({
      id: `annot-${t.id}`,
      label: t.label,
      icon: t.icon,
      shortcut: t.key,
      onSelect: () => (t.id === 'stamp' ? this.openStampMenu() : this.setTool(t.id)),
    }));
    items.push({ id: 'annot-insert-image', label: 'Insert image', icon: 'image', onSelect: () => this.onInsertImage() });
    items.push('separator', { id: 'swatches', el: this.swatchesEl }, { id: 'width', el: this.widthEl });
    ribbon.setTools('annotate', items);
    ribbon.enableTab('annotate');
    ribbon.onChange((tab) => {
      this.closeMenu();
      if (tab === 'annotate') this.sync();
    });

    window.addEventListener('keydown', (e) => {
      if (this.ribbon.activeTab !== 'annotate' || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const t = TOOLS.find((x) => x.key === e.key.toUpperCase());
      if (!t) return;
      e.preventDefault();
      if (t.id === 'stamp') this.openStampMenu();
      else this.setTool(t.id);
    });
    this.sync();
  }

  /** Style for the current tool (markup, shapes and text keep separate colors). */
  get style(): ToolStyle {
    const color = this.tool === 'stamp' ? this.stamp.color : this.colors[this.colorGroup()];
    return { color, opacity: 1, width: this.width, fill: null, fontSize: this.fontSize };
  }

  private colorGroup(): 'markup' | 'shape' | 'text' {
    return MARKUP.has(this.tool) ? 'markup' : this.tool === 'text' ? 'text' : 'shape';
  }

  setTool(t: ToolId): void {
    this.closeMenu();
    this.tool = t;
    this.sync();
    this.emit();
  }

  setColor(color: string): void {
    this.colors[this.colorGroup()] = color;
    this.sync();
    this.emit();
  }

  onChange(cb: (t: ToolId) => void): void {
    this.listeners.push(cb);
  }

  private emit(): void {
    this.listeners.forEach((l) => l(this.tool));
  }

  private sync(): void {
    for (const t of TOOLS) this.ribbon.setPressed(`annot-${t.id}`, t.id === this.tool);
    const color = this.style.color;
    for (const b of this.swatchesEl.querySelectorAll<HTMLElement>('.swatch')) {
      b.setAttribute('aria-pressed', String(b.dataset.color === color));
    }
    this.widthEl.hidden = !STROKED.has(this.tool);
    this.swatchesEl.hidden = this.tool === 'select' || this.tool === 'stamp';
  }

  private openStampMenu(): void {
    if (this.menu) return this.closeMenu();
    const anchor = this.ribbon.toolbarEl.querySelector<HTMLElement>('[data-tool="annot-stamp"]');
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Stamps');
    const addItem = (s: StampDef, label: string) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.className = 'menu-item';
      item.innerHTML = `<span class="stamp-chip" style="--c:${s.color}"></span>`;
      item.querySelector('span')!.textContent = s.label.toUpperCase();
      if (s.by || (s.date && s.date !== 'none')) item.querySelector('span')!.append(Object.assign(document.createElement('small'), { textContent: s.by ? ` by ${s.by}` : ' + date' }));
      item.setAttribute('aria-label', label);
      item.addEventListener('click', () => {
        this.stamp = s;
        this.setTool('stamp');
      });
      menu.append(item);
    };
    for (const s of STAMPS) addItem(s, s.label);
    const recents = recentStamps();
    if (recents.length) menu.append(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
    for (const s of recents) addItem(s, `${s.label}${s.by ? ` by ${s.by}` : ''}`);
    const custom = document.createElement('button');
    custom.type = 'button';
    custom.setAttribute('role', 'menuitem');
    custom.className = 'menu-item';
    custom.textContent = 'Custom stamp…';
    custom.addEventListener('click', async () => {
      this.closeMenu();
      const s = await openStampDialog();
      if (!s) return;
      rememberStamp(s);
      this.stamp = s;
      this.setTool('stamp');
    });
    menu.append(custom);
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeMenu();
    });
    const box = anchor?.getBoundingClientRect();
    menu.style.left = `${box?.left ?? 0}px`;
    menu.style.top = `${(box?.bottom ?? 0) + 4}px`;
    document.body.append(menu);
    this.menu = menu;
    (menu.firstElementChild as HTMLElement).focus();
    setTimeout(() => window.addEventListener('pointerdown', this.outside, { once: true }));
  }

  private outside = (e: PointerEvent) => {
    if (this.menu && !this.menu.contains(e.target as Node)) this.closeMenu();
    else if (this.menu) window.addEventListener('pointerdown', this.outside, { once: true });
  };

  private closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }
}
