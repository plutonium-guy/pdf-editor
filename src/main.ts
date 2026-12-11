import { Engine } from './engine/client';

const enginePromise = Engine.create();

const app = document.getElementById('app')!;
app.innerHTML = `<input type="file" accept="application/pdf,.pdf" /> <span data-testid="page-count"></span><div id="pages"></div>`;
const input = app.querySelector('input')!;
input.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;
  const engine = await enginePromise;
  const info = await engine.open(await file.arrayBuffer());
  app.querySelector('[data-testid=page-count]')!.textContent = String(info.pageCount);
  const bmp = await engine.render(0, 1);
  const c = document.createElement('canvas');
  c.dataset.testid = 'page-0';
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  app.querySelector('#pages')!.append(c);
});
