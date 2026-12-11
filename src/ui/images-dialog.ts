/** "Create PDF from images": order the images and choose the page layout. */
import type { ImagePageOptions } from '../edit/images-to-pdf';

export function openImagesDialog(files: File[]): Promise<{ files: File[]; options: ImagePageOptions } | null> {
  const order = [...files];
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'img-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="img-t">Create PDF from images</h2>
      <ul class="bm-list img-list"></ul>
      <div class="field-row">
        <label class="field"><span>Page size</span><select aria-label="Page size"><option value="fit">Fit to image</option><option value="a4">A4</option><option value="letter">Letter</option></select></label>
        <label class="field"><span>Orientation</span><select aria-label="Orientation"><option value="auto">Automatic</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
        <label class="field"><span>Margin</span><select aria-label="Margin"><option value="0">None</option><option value="18">Small</option><option value="36">Large</option></select></label>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Create PDF</button>
      </div>
    </form>`;
  const list = dlg.querySelector('ul')!;
  const render = () => {
    list.replaceChildren();
    order.forEach((f, i) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'grow';
      name.textContent = `${i + 1}. ${f.name}`;
      li.append(name);
      for (const [label, text, d] of [['Move up', '↑', -1], ['Move down', '↓', 1]] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'icon-btn sm';
        b.textContent = text;
        b.title = label;
        b.setAttribute('aria-label', label);
        b.disabled = !order[i + d];
        b.addEventListener('click', () => {
          [order[i], order[i + d]] = [order[i + d], order[i]];
          render();
        });
        li.append(b);
      }
      list.append(li);
    });
  };
  render();
  const size = dlg.querySelector<HTMLSelectElement>('[aria-label="Page size"]')!;
  const sync = () => {
    for (const l of ['Orientation', 'Margin']) dlg.querySelector<HTMLSelectElement>(`[aria-label="${l}"]`)!.disabled = size.value === 'fit';
  };
  size.addEventListener('change', sync);
  sync();
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: { files: File[]; options: ImagePageOptions } | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const sel = (l: string) => dlg.querySelector<HTMLSelectElement>(`[aria-label="${l}"]`)!.value;
      done({ files: order, options: { size: sel('Page size') as ImagePageOptions['size'], orientation: sel('Orientation') as ImagePageOptions['orientation'], margin: Number(sel('Margin')) } });
    });
    dlg.showModal();
    dlg.querySelector<HTMLElement>('button[type=submit]')!.focus();
  });
}
