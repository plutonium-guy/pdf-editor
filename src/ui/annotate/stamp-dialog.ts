/** "Custom stamp" dialog: text, colour, optional author and date line. */
import { SWATCHES, type StampDef } from './tools';

export function openStampDialog(): Promise<StampDef | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog stamp-dialog';
  dlg.setAttribute('aria-labelledby', 'stamp-dlg-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="stamp-dlg-t">Custom stamp</h2>
      <label class="field"><span>Text</span><input class="text-input" aria-label="Stamp text" maxlength="40" placeholder="e.g. Paid"></label>
      <div class="field"><span>Colour</span><div class="swatches" role="group" aria-label="Stamp colour"></div></div>
      <label class="field"><span>By (optional)</span><input class="text-input" aria-label="By" maxlength="40" autocomplete="name"></label>
      <label class="field"><span>Date</span><select aria-label="Date"><option value="none">No date</option><option value="date">Date</option><option value="datetime">Date and time</option></select></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Use stamp</button>
      </div>
    </form>`;
  const text = dlg.querySelector<HTMLInputElement>('[aria-label="Stamp text"]')!;
  const by = dlg.querySelector<HTMLInputElement>('[aria-label=By]')!;
  const date = dlg.querySelector<HTMLSelectElement>('[aria-label=Date]')!;
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  let color = SWATCHES[1][1];
  const sw = dlg.querySelector('.swatches')!;
  for (const [name, c] of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.setProperty('--c', c);
    b.title = name;
    b.setAttribute('aria-label', name);
    b.setAttribute('aria-pressed', String(c === color));
    b.addEventListener('click', () => {
      color = c;
      for (const x of sw.children) x.setAttribute('aria-pressed', String(x === b));
    });
    sw.append(b);
  }
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: StampDef | null) => {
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
      if (!text.value.trim()) {
        error.textContent = 'Enter the stamp text';
        error.hidden = false;
        return text.focus();
      }
      done({ label: text.value.trim(), color, by: by.value.trim() || undefined, date: date.value as StampDef['date'] });
    });
    dlg.showModal();
    text.focus();
  });
}
