import './styles.css';
import { Engine } from './engine/client';
import { App } from './ui/app';
import { initTheme } from './ui/theme';

initTheme();
// Start downloading and compiling the engine before the UI mounts.
const enginePromise = Engine.create();
const app = new App(document.getElementById('app')!, enginePromise);

// Temporary first-page preview until the viewer lands (Task 7).
app.on('docOpened', async (doc) => {
  app.statusLeft.innerHTML = `Page 1 / <span data-testid="page-count">${doc.info.pageCount}</span>`;
  const bmp = await (await app.getEngine()).render(0, 1);
  const c = document.createElement('canvas');
  c.dataset.testid = 'page-0';
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  app.canvasArea.querySelector('canvas')?.remove();
  app.canvasArea.append(c);
});
