import { icon } from './icons';
import { showToast } from './toast';

/**
 * Asks for a password. `attempt` is called with each entry; it resolves true when the
 * password worked, false when it was wrong (dialog shows "Wrong password" and stays open).
 * Resolves true on success, false on cancel. Any other error (corrupt file, engine failure)
 * closes the dialog with an error message and resolves false.
 */
export function askPassword(fileName: string, attempt: (pw: string) => Promise<boolean>): Promise<boolean> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'pw-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <div class="dialog-icon">${icon('lock', 22)}</div>
      <h2 id="pw-title">This PDF is password-protected</h2>
      <p class="muted"></p>
      <label class="field">
        <span>Password</span>
        <input type="password" name="pw" autocomplete="off" required />
      </label>
      <p class="error" role="alert" hidden>Wrong password</p>
      <div class="dialog-actions">
        <button type="button" class="btn" value="cancel">Cancel</button>
        <button type="submit" class="btn primary">Open</button>
      </div>
    </form>`;
  dlg.querySelector('.muted')!.textContent = `Enter the password to open “${fileName}”.`;
  document.body.append(dlg);
  const form = dlg.querySelector('form')!;
  const input = dlg.querySelector('input')!;
  const error = dlg.querySelector<HTMLElement>('.error')!;
  const openBtn = dlg.querySelector<HTMLButtonElement>('button[type=submit]')!;

  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(ok);
    };
    dlg.querySelector('button[value=cancel]')!.addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(false);
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      openBtn.disabled = true;
      error.hidden = true;
      let ok: boolean;
      try {
        ok = await attempt(input.value);
      } catch (err) {
        const msg = (err as { message?: string }).message;
        showToast(`Couldn’t open this file${msg ? `: ${msg}` : '.'}`, 'error');
        return finish(false);
      }
      openBtn.disabled = false;
      if (ok) finish(true);
      else {
        error.hidden = false;
        input.select();
      }
    });
    dlg.showModal();
    input.focus();
  });
}
