/**
 * Modal yes/no question. Resolves true for the confirm button, false for the cancel button,
 * null when dismissed (Esc).
 */
export function confirmDialog(opts: { title: string; body?: string; confirm: string; cancel?: string; danger?: boolean }): Promise<boolean | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'confirm-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="confirm-title"></h2>
      <p class="muted" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="no"></button>
        <button type="submit" class="btn ${opts.danger ? 'danger' : 'primary'}" data-v="yes"></button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = opts.title;
  const p = dlg.querySelector('p')!;
  if (opts.body) {
    p.textContent = opts.body;
    p.hidden = false;
  }
  dlg.querySelector('[data-v=no]')!.textContent = opts.cancel ?? 'Cancel';
  dlg.querySelector('[data-v=yes]')!.textContent = opts.confirm;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: boolean | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=no]')!.addEventListener('click', () => done(false));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      done(true);
    });
    dlg.showModal();
    dlg.querySelector<HTMLButtonElement>('[data-v=yes]')!.focus();
  });
}
