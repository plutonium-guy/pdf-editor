import './styles.css';
import { Engine } from './engine/client';
import { AnnotStore } from './edit/annotations';
import { AnnotationLayer } from './ui/annotate/layer';
import { AnnotateTools } from './ui/annotate/tools';
import { App } from './ui/app';
import { initTheme } from './ui/theme';
import { setupSave } from './ui/save';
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
const layer = new AnnotationLayer(viewer, () => store, annotTools, () => app.engineNow, editing);
app.ribbon.onChange(() => layer.syncCursor());

app.on('docOpened', async (doc) => {
  const engine = app.engineNow!;
  store = new AnnotStore(engine, app.history, (pages) => {
    viewer.refresh(pages);
    thumbs.invalidate(pages);
  });
  search.reset();
  viewer.load(doc.info.pageSizes);
  thumbs.load(doc.info.pageSizes);
  side.select('thumbs');
  viewer.el.focus();
  const outline = await (await app.getEngine()).outline();
  renderOutline(outlineEl, outline, (p) => viewer.goTo(p));
  side.setVisible('outline', outline.length > 0);
});
app.on('docClosed', () => {
  store = null;
  search.reset();
  viewer.clear();
  thumbs.clear();
});
