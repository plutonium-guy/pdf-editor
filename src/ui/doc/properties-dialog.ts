/** Document properties (metadata): title, author, subject, keywords, creator, producer. */
export interface DocProps {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  /** Also drop the XMP metadata stream. */
  clearXmp: boolean;
}

const FIELDS: [keyof Omit<DocProps, 'clearXmp'>, string][] = [
  ['title', 'Title'],
  ['author', 'Author'],
  ['subject', 'Subject'],
  ['keywords', 'Keywords'],
  ['creator', 'Creator'],
  ['producer', 'Producer'],
];

export function openPropertiesDialog(p: Omit<DocProps, 'clearXmp'>): Promise<DocProps | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'props-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="props-t">Document properties</h2>
      ${FIELDS.map(([k, l]) => `<label class="field"><span>${l}</span><input class="text-input" data-k="${k}" aria-label="${l}"></label>`).join('')}
      <div class="dialog-actions">
        <button type="button" class="btn danger-text" data-v="clear">Clear all</button><span class="spacer"></span>
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Save properties</button>
      </div>
    </form>`;
  for (const [k] of FIELDS) dlg.querySelector<HTMLInputElement>(`[data-k=${k}]`)!.value = p[k];
  let clearXmp = false;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: DocProps | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=clear]')!.addEventListener('click', () => {
      for (const i of dlg.querySelectorAll<HTMLInputElement>('input')) i.value = '';
      clearXmp = true;
    });
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = Object.fromEntries(FIELDS.map(([k]) => [k, dlg.querySelector<HTMLInputElement>(`[data-k=${k}]`)!.value.trim()])) as Omit<DocProps, 'clearXmp'>;
      done({ ...v, clearXmp });
    });
    dlg.showModal();
    dlg.querySelector<HTMLInputElement>('input')!.focus();
  });
}
