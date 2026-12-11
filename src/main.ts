import './styles.css';
import { Engine } from './engine/client';
import { AnnotStore } from './edit/annotations';
import { FormStore } from './edit/forms';
import { FormsTab } from './ui/forms/forms';
import { PagesTab } from './ui/pages/tools';
import { AnnotationLayer } from './ui/annotate/layer';
import { AnnotateTools } from './ui/annotate/tools';
import { PropertiesPanel } from './ui/annotate/properties';
import { Selection, SelectionLayer } from './ui/annotate/selection';
import { SignTools } from './ui/sign/tools';
import { App } from './ui/app';
import { initTheme } from './ui/theme';
import { saveSettings, setupSave } from './ui/save';
import { renderOutline, Search } from './ui/search';
import { SidePanel } from './ui/side-panel';
import { Thumbnails } from './ui/thumbnails';
import { setupViewTools } from './ui/view-tools';
import { Viewer } from './ui/viewer';

initTheme();
// The App starts downloading and compiling the engine as it mounts (and restarts it after a crash).
const app = new App(document.getElementById('app')!, () => Engine.create());
const render = async (i: number, s: number) => (await app.getEngine()).render(i, s);

const viewer = new Viewer(app.canvasArea, render);
const thumbs = new Thumbnails(render, (p) => viewer.goTo(p));
const outlineEl = document.createElement('div');
const search = new Search(() => app.getEngine(), viewer, app.canvasArea);
const side = new SidePanel({ thumbs: thumbs.el, outline: outlineEl, results: search.resultsEl });
app.leftPanel.append(side.el);
viewer.on('pageChange', (p) => thumbs.setCurrent(p));
search.onResults = (hits) => side.setVisible('results', hits.length > 0);

setupViewTools(app, viewer, { onSearch: () => search.open() });
setupSave(app);

// Annotations: one store per open document; every change re-renders the pages it touched.
let store: AnnotStore | null = null;
const annotTools = new AnnotateTools(app.ribbon);
const editing = () => app.ribbon.activeTab === 'annotate' || app.ribbon.activeTab === 'sign';
const layer = new AnnotationLayer(viewer, () => store, annotTools, () => app.engineNow, () => app.ribbon.activeTab === 'annotate');
const selection = new Selection();
new SignTools(app.ribbon, viewer, () => store, annotTools, selection);
const selectionLayer = new SelectionLayer(viewer, () => store, annotTools, selection, editing);
const properties = new PropertiesPanel(app.rightPanel, () => store, selection, () => app.doc?.info.pageCount ?? 0, (id, page) => {
  if (!editing()) app.ribbon.select('annotate');
  annotTools.setTool('select');
  viewer.goTo(page);
  selection.select(id);
});
app.ribbon.onChange(() => {
  layer.syncCursor();
  if (!editing()) selection.select(null);
});
// Forms: one store per open document; controls only while the Forms tab is active.
let forms: FormStore | null = null;
const formsTab = new FormsTab(app, viewer, () => forms);

const pagesTab = new PagesTab(app, viewer, render);

layer.onCreated = (id, _page, tool) => {
  if (tool !== 'note') return;
  selection.select(id);
  properties.focusComment();
};

app.on('docOpened', async (doc) => {
  const engine = app.engineNow!;
  store = new AnnotStore(engine, app.history, (pages) => {
    viewer.refresh(pages);
    thumbs.invalidate(pages);
    pagesTab.invalidate(pages);
  });
  store.onChange(() => {
    selectionLayer.draw();
    void properties.render();
  });
  forms = new FormStore(engine, app, (pages) => {
    viewer.refresh(pages);
    thumbs.invalidate(pages);
    pagesTab.invalidate(pages);
  });
  forms.onChange((pages) => formsTab.storeChanged(pages));
  saveSettings.flatten = false; // a per-document choice
  formsTab.reset();
  selection.select(null);
  // List annotations document-wide only after the first pages had their turn in the engine.
  properties.allowComments(false);
  setTimeout(() => {
    const go = () => store && properties.allowComments(true);
    'requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 2000 }) : go();
  }, 400);
  search.reset();
  viewer.load(doc.info.pageSizes);
  thumbs.load(doc.info.pageSizes);
  pagesTab.grid.setSelection([]);
  pagesTab.reload();
  side.select('thumbs');
  viewer.el.focus();
  const outline = await (await app.getEngine()).outline();
  renderOutline(outlineEl, outline, (p) => viewer.goTo(p));
  side.setVisible('outline', outline.length > 0);
});
app.on('docChanged', async (doc) => {
  const keep = viewer.currentPage();
  selection.select(null);
  search.reset();
  viewer.load(doc.info.pageSizes);
  thumbs.load(doc.info.pageSizes);
  viewer.goTo(Math.min(keep, doc.info.pageCount - 1));
  store?.invalidateAll();
  forms?.invalidateAll();
  pagesTab.reload();
  const outline = await (await app.getEngine()).outline();
  renderOutline(outlineEl, outline, (p) => viewer.goTo(p));
  side.setVisible('outline', outline.length > 0);
});
app.on('docClosed', () => {
  store = null;
  forms = null;
  formsTab.reset();
  pagesTab.reload();
  selection.select(null);
  // List annotations document-wide only after the first pages had their turn in the engine.
  properties.allowComments(false);
  setTimeout(() => {
    const go = () => store && properties.allowComments(true);
    'requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 2000 }) : go();
  }, 400);
  search.reset();
  viewer.clear();
  thumbs.clear();
});
