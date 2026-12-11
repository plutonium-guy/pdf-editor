/** "Add link" / "Edit link" dialog: web address, email or phone (or shows a page target). */
import type { LinkTarget } from '../../engine/protocol';

type Kind = 'web' | 'email' | 'phone' | 'page';
export type LinkDialogResult = { target: LinkTarget } | 'delete' | null;

const FIELDS: Record<Kind, { label: string; type: string; placeholder: string }> = {
  web: { label: 'Web address', type: 'url', placeholder: 'https://example.com' },
  email: { label: 'Email address', type: 'email', placeholder: 'name@example.com' },
  phone: { label: 'Phone number', type: 'tel', placeholder: '+1 555 123 4567' },
  page: { label: 'Page number', type: 'number', placeholder: '1' },
};

function kindOf(t?: LinkTarget): { kind: Kind; value: string } {
  if (t?.kind === 'page') return { kind: 'page', value: String(t.value + 1) };
  if (t?.kind !== 'uri') return { kind: 'web', value: '' };
  if (t.value.startsWith('mailto:')) return { kind: 'email', value: t.value.slice(7) };
  if (t.value.startsWith('tel:')) return { kind: 'phone', value: t.value.slice(4) };
  return { kind: 'web', value: t.value };
}

/** The URI for a field value, or an error message. */
export function toUri(kind: Exclude<Kind, 'page'>, raw: string): { uri: string } | { error: string } {
  const v = raw.trim();
  if (kind === 'web') {
    if (!v) return { error: 'Enter a web address' };
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
    try {
      const u = new URL(withScheme);
      if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw new Error();
      return { uri: u.href };
    } catch {
      return { error: 'Enter a web address like example.com' };
    }
  }
  if (kind === 'email') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { uri: `mailto:${v}` } : { error: 'Enter an email address like name@example.com' };
  }
  const digits = v.replace(/[\s().-]/g, '');
  return /^\+?\d{3,}$/.test(digits) ? { uri: `tel:${digits}` } : { error: 'Enter a phone number' };
}

let seq = 0;

export function openLinkDialog(opts: { target?: LinkTarget; editing: boolean; pageCount: number }): Promise<LinkDialogResult> {
  const uid = `link-${++seq}`;
  const start = kindOf(opts.target);
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog link-dialog';
  dlg.setAttribute('aria-labelledby', `${uid}-t`);
  const pageNote =
    opts.target?.kind === 'page'
      ? `<p class="muted small">Goes to page ${opts.target.value + 1}.</p>`
      : opts.target?.kind === 'other'
        ? '<p class="muted small">This link runs an action this editor can’t change. Enter a new target to replace it.</p>'
        : '';
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="${uid}-t">${opts.editing ? 'Edit link' : 'Add link'}</h2>
      ${pageNote}
      <div class="seg link-kinds" role="radiogroup" aria-label="Link to">
        ${(['web', 'email', 'phone', 'page'] as Kind[]).map((k) => `<label><input type="radio" name="${uid}-k" value="${k}"> ${{ web: 'Web', email: 'Email', phone: 'Phone', page: 'Page' }[k]}</label>`).join('')}
      </div>
      <label class="field"><span></span><input class="text-input" spellcheck="false" autocomplete="off"></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        ${opts.editing ? '<button type="button" class="btn danger-text" data-v="delete">Delete link</button><span class="spacer"></span>' : ''}
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Save link</button>
      </div>
    </form>`;
  const input = dlg.querySelector<HTMLInputElement>('.field input')!;
  const label = dlg.querySelector<HTMLElement>('.field span')!;
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  let kind: Kind = start.kind;
  const values: Record<Kind, string> = { web: '', email: '', phone: '', page: '' };
  values[start.kind] = start.value;
  const show = () => {
    const f = FIELDS[kind];
    label.textContent = f.label;
    input.setAttribute('aria-label', f.label);
    input.type = f.type;
    input.placeholder = f.placeholder;
    input.value = values[kind];
    error.hidden = true;
  };
  for (const r of dlg.querySelectorAll<HTMLInputElement>('input[type=radio]')) {
    r.checked = r.value === kind;
    r.addEventListener('change', () => {
      values[kind] = input.value;
      kind = r.value as Kind;
      show();
      input.focus();
    });
  }
  show();
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: LinkDialogResult) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.querySelector('[data-v=delete]')?.addEventListener('click', () => done('delete'));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      if (kind === 'page') {
        const n = Number(input.value);
        if (!Number.isInteger(n) || n < 1 || n > opts.pageCount) {
          error.textContent = `Enter a page number from 1 to ${opts.pageCount}`;
          error.hidden = false;
          return input.focus();
        }
        return done({ target: { kind: 'page', value: n - 1 } });
      }
      const r = toUri(kind, input.value);
      if ('error' in r) {
        error.textContent = r.error;
        error.hidden = false;
        input.focus();
        return;
      }
      done({ target: { kind: 'uri', value: r.uri } });
    });
    dlg.showModal();
    input.focus();
  });
}
