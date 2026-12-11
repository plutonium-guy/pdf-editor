import './styles.css';
import { Engine } from './engine/client';
import { App } from './ui/app';
import { initTheme } from './ui/theme';
import { Thumbnails } from './ui/thumbnails';
import { setupViewTools } from './ui/view-tools';
import { Viewer } from './ui/viewer';

initTheme();
// Start downloading and compiling the engine before the UI mounts.
const enginePromise = Engine.create();
const app = new App(document.getElementById('app')!, enginePromise);
const render = async (i: number, s: number) => (await app.getEngine()).render(i, s);

const viewer = new Viewer(app.canvasArea, render);
const thumbs = new Thumbnails(render, (p) => viewer.goTo(p));
app.leftPanel.append(thumbs.el);
viewer.on('pageChange', (p) => thumbs.setCurrent(p));

setupViewTools(app, viewer, { onSearch: () => {} });

app.on('docOpened', (doc) => {
  viewer.load(doc.info.pageSizes);
  thumbs.load(doc.info.pageSizes);
  viewer.el.focus();
});
app.on('docClosed', () => {
  viewer.clear();
  thumbs.clear();
});
