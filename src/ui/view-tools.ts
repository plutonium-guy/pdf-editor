import type { App } from './app';
import type { ToolItem } from './ribbon';
import { toggleTheme } from './theme';
import type { Viewer } from './viewer';

/** View tab toolbar, status-bar page indicator and view keyboard shortcuts. */
export function setupViewTools(app: App, viewer: Viewer, extra: { onSearch(): void }): void {
  // Zoom % field
  const zoomWrap = document.createElement('label');
  zoomWrap.className = 'zoom-field';
  const zoomInput = document.createElement('input');
  zoomInput.type = 'text';
  zoomInput.inputMode = 'numeric';
  zoomInput.setAttribute('aria-label', 'Zoom');
  zoomWrap.append(zoomInput);
  const showZoom = (z: number) => (zoomInput.value = `${Math.round(z * 100)}%`);
  zoomInput.addEventListener('focus', () => zoomInput.select());
  zoomInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const n = parseFloat(zoomInput.value);
      if (Number.isFinite(n) && n > 0) viewer.setZoom(n / 100);
      else showZoom(viewer.zoomLevel);
      viewer.el.focus();
    } else if (e.key === 'Escape') {
      showZoom(viewer.zoomLevel);
      viewer.el.focus();
    }
  });
  zoomInput.addEventListener('blur', () => showZoom(viewer.zoomLevel));
  viewer.on('zoomChange', showZoom);

  const layoutTools = { single: 'single', continuous: 'continuous', 'two-up': 'twoUp' } as const;
  const tools: ToolItem[] = [
    { id: 'toggle-left', label: 'Toggle sidebar', short: 'Sidebar', icon: 'panelLeft', onSelect: () => app.leftPanel.classList.toggle('collapsed') },
    'separator',
    { id: 'fit-width', label: 'Fit width', icon: 'fitWidth', shortcut: '⌘0', onSelect: () => viewer.setZoom('fit-width') },
    { id: 'fit-page', label: 'Fit page', icon: 'fitPage', onSelect: () => viewer.setZoom('fit-page') },
    { id: 'zoom-out', label: 'Zoom out', icon: 'zoomOut', shortcut: '⌘−', onSelect: () => viewer.zoomOut() },
    { id: 'zoom', el: zoomWrap },
    { id: 'zoom-in', label: 'Zoom in', icon: 'zoomIn', shortcut: '⌘+', onSelect: () => viewer.zoomIn() },
    'separator',
    { id: 'layout-single', label: 'Single page', short: 'Single', icon: layoutTools.single, onSelect: () => viewer.setLayout('single') },
    { id: 'layout-continuous', label: 'Continuous', icon: layoutTools.continuous, onSelect: () => viewer.setLayout('continuous') },
    { id: 'layout-two-up', label: 'Two pages', icon: layoutTools['two-up'], onSelect: () => viewer.setLayout('two-up') },
    'separator',
    { id: 'rotate-left', label: 'Rotate left', short: 'Rotate', icon: 'rotateLeft', onSelect: () => viewer.rotateView(-90) },
    { id: 'rotate-right', label: 'Rotate right', short: 'Rotate', icon: 'rotateRight', onSelect: () => viewer.rotateView(90) },
    'separator',
    { id: 'search', label: 'Search', icon: 'search', shortcut: '⌘F', showLabel: true, onSelect: extra.onSearch },
    { id: 'theme', label: 'Toggle dark mode', short: 'Dark mode', icon: 'moon', onSelect: toggleTheme },
    { id: 'toggle-right', label: 'Toggle properties panel', short: 'Properties', icon: 'panelRight', onSelect: () => app.rightPanel.classList.toggle('collapsed') },
  ];
  app.ribbon.setTools('view', tools);
  const syncLayout = () => {
    for (const l of ['single', 'continuous', 'two-up'] as const) app.ribbon.setPressed(`layout-${l}`, viewer.layoutMode === l);
  };
  viewer.on('layoutChange', syncLayout);
  app.ribbon.onChange(syncLayout);

  // Status bar: "Page [n] / N"
  app.statusLeft.innerHTML = `<label class="page-ind">Page <input type="text" inputmode="numeric" aria-label="Page number" value="1" /> / <span data-testid="page-count">0</span></label>`;
  const pageInput = app.statusLeft.querySelector('input')!;
  const pageCount = app.statusLeft.querySelector('[data-testid=page-count]')!;
  pageInput.addEventListener('focus', () => pageInput.select());
  pageInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const n = parseInt(pageInput.value, 10);
    if (Number.isFinite(n)) viewer.goTo(n - 1);
    pageInput.value = String(viewer.currentPage() + 1);
    viewer.el.focus();
  });
  viewer.on('pageChange', (p) => {
    if (document.activeElement !== pageInput) pageInput.value = String(p + 1);
  });
  app.on('docOpened', (doc) => {
    pageCount.textContent = String(doc.info.pageCount);
    pageInput.value = '1';
    syncLayout();
  });

  window.addEventListener('keydown', (e) => {
    if (!app.doc || !(e.metaKey || e.ctrlKey)) return;
    if (e.key === '=' || e.key === '+') viewer.zoomIn();
    else if (e.key === '-' || e.key === '_') viewer.zoomOut();
    else if (e.key === '0') viewer.setZoom('fit-width');
    else if (e.key.toLowerCase() === 'f') extra.onSearch();
    else return;
    e.preventDefault();
  });
}
