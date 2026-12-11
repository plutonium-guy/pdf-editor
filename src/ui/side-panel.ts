/** Left panel with tabs: Thumbnails / Outline / Results. Tabs can be shown or hidden. */
export type SideTab = 'thumbs' | 'outline' | 'results';

const LABELS: Record<SideTab, string> = { thumbs: 'Thumbnails', outline: 'Outline', results: 'Results' };

export class SidePanel {
  readonly el: HTMLElement;
  private tabs = new Map<SideTab, HTMLButtonElement>();
  private views = new Map<SideTab, HTMLElement>();
  private active: SideTab = 'thumbs';

  constructor(views: Record<SideTab, HTMLElement>) {
    this.el = document.createElement('div');
    this.el.className = 'side';
    const bar = document.createElement('div');
    bar.className = 'side-tabs';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', 'Sidebar');
    const body = document.createElement('div');
    body.className = 'side-body';
    for (const id of Object.keys(LABELS) as SideTab[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'side-tab';
      b.setAttribute('role', 'tab');
      b.textContent = LABELS[id];
      b.addEventListener('click', () => this.select(id));
      bar.append(b);
      this.tabs.set(id, b);
      const v = views[id];
      v.setAttribute('role', 'tabpanel');
      body.append(v);
      this.views.set(id, v);
    }
    this.el.append(bar, body);
    this.setVisible('outline', false);
    this.setVisible('results', false);
    this.sync();
  }

  select(id: SideTab): void {
    this.active = id;
    this.sync();
  }

  setVisible(id: SideTab, visible: boolean): void {
    this.tabs.get(id)!.hidden = !visible;
    if (!visible && this.active === id) this.active = 'thumbs';
    this.sync();
  }

  private sync(): void {
    for (const [id, b] of this.tabs) {
      b.setAttribute('aria-selected', String(id === this.active));
      this.views.get(id)!.hidden = id !== this.active;
    }
  }
}
