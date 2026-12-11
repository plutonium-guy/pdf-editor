/** "New … field" dialog: name and options for a form field being created. */
export type FieldType = 'text' | 'multiline' | 'dropdown' | 'list' | 'checkbox' | 'radio' | 'signature';

export interface FieldSpec {
  type: FieldType;
  name: string;
  value?: string;
  options?: string[];
  maxLength?: number;
  comb?: boolean;
  multiselect?: boolean;
  checked?: boolean;
  required?: boolean;
  readOnly?: boolean;
}

export const FIELD_LABEL: Record<FieldType, string> = {
  text: 'Text',
  multiline: 'Multi-line text',
  dropdown: 'Dropdown',
  list: 'List',
  checkbox: 'Checkbox',
  radio: 'Radio button',
  signature: 'Signature box',
};

const TITLE: Record<FieldType, string> = {
  text: 'New text field',
  multiline: 'New multi-line text field',
  dropdown: 'New dropdown field',
  list: 'New list field',
  checkbox: 'New checkbox',
  radio: 'New radio button',
  signature: 'New signature box',
};

/**
 * Asks for the field's settings. `validate` runs on submit (e.g. duplicate names) and returns an
 * error message to show, or null to accept.
 */
export function openFieldDialog(
  type: FieldType,
  defaultName: string,
  validate: (s: FieldSpec) => Promise<string | null>,
  initial?: FieldSpec,
): Promise<FieldSpec | null> {
  const editing = !!initial;
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog field-dialog';
  dlg.setAttribute('aria-labelledby', 'field-dlg-t');
  const text = type === 'text' || type === 'multiline';
  const choice = type === 'dropdown' || type === 'list';
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="field-dlg-t"></h2>
      <label class="field"><span>${type === 'radio' ? 'Group name' : 'Field name'}</span><input class="text-input" data-k="name" aria-label="${type === 'radio' ? 'Group name' : 'Field name'}" maxlength="80"></label>
      ${type === 'radio' ? '<label class="field"><span>Value</span><input class="text-input" data-k="value" aria-label="Value" maxlength="40"></label>' : ''}
      ${text ? '<label class="field"><span>Default value</span><input class="text-input" data-k="value" aria-label="Default value"></label>' : ''}
      ${choice ? '<label class="field"><span>Options (one per line)</span><textarea class="text-input" data-k="options" aria-label="Options (one per line)" rows="4"></textarea></label>' : ''}
      ${text ? '<label class="field"><span>Maximum length</span><input class="text-input num" type="number" min="1" data-k="max" aria-label="Maximum length"></label>' : ''}
      <div class="field-checks">
        ${text ? '<label><input type="checkbox" data-k="comb"> Divide into boxes</label>' : ''}
        ${type === 'list' ? '<label><input type="checkbox" data-k="multi"> Allow multiple selections</label>' : ''}
        ${type === 'checkbox' ? '<label><input type="checkbox" data-k="checked"> Checked by default</label>' : ''}
        ${type === 'radio' ? '<label><input type="checkbox" data-k="checked"> Selected by default</label>' : ''}
        ${type !== 'signature' ? '<label><input type="checkbox" data-k="required"> Required</label><label><input type="checkbox" data-k="readonly"> Read-only</label>' : ''}
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">${initial ? 'Save field' : 'Create field'}</button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = editing ? TITLE[type].replace(/^New /, 'Edit ') : TITLE[type];
  const q = <T extends HTMLElement>(k: string) => dlg.querySelector<T>(`[data-k=${k}]`);
  const name = q<HTMLInputElement>('name')!;
  name.value = initial?.name ?? defaultName;
  if (initial) {
    const set = (k: string, v: string | boolean | undefined) => {
      const el = q<HTMLInputElement | HTMLTextAreaElement>(k);
      if (!el) return;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
      else if (v !== undefined && v !== false) el.value = String(v);
    };
    set('value', initial.value);
    set('options', initial.options?.join('\n'));
    set('max', initial.maxLength ? String(initial.maxLength) : undefined);
    set('comb', initial.comb);
    set('multi', initial.multiselect);
    set('checked', initial.checked);
    set('required', initial.required);
    set('readonly', initial.readOnly);
    // A radio button's value names the button, not the group: not editable here.
    if (type === 'radio') q<HTMLInputElement>('value')?.setAttribute('readonly', '');
  }
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  const showError = (m: string) => {
    error.textContent = m;
    error.hidden = false;
  };
  for (const [k, label] of [['comb', 'Divide into boxes'], ['multi', 'Allow multiple selections'], ['checked', type === 'radio' ? 'Selected by default' : 'Checked by default'], ['required', 'Required'], ['readonly', 'Read-only']]) {
    q<HTMLInputElement>(k)?.setAttribute('aria-label', label);
  }
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: FieldSpec | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const spec: FieldSpec = { type, name: name.value.trim() };
      if (!spec.name) return showError(type === 'radio' ? 'Enter a group name.' : 'Enter a field name.');
      const value = q<HTMLInputElement>('value')?.value.trim();
      if (value) spec.value = value;
      if (type === 'radio' && !value) return showError('Enter the value this button stands for.');
      const opts = q<HTMLTextAreaElement>('options')?.value.split('\n').map((s) => s.trim()).filter(Boolean);
      if (choice) {
        if (!opts?.length) return showError('Enter at least one option.');
        if (new Set(opts).size !== opts.length) return showError('Options must be different from each other.');
        spec.options = opts;
      }
      const max = Number(q<HTMLInputElement>('max')?.value || 0);
      if (max > 0) spec.maxLength = Math.floor(max);
      spec.comb = q<HTMLInputElement>('comb')?.checked || undefined;
      if (spec.comb && !spec.maxLength) return showError('“Divide into boxes” needs a maximum length.');
      if (spec.value && spec.maxLength && spec.value.length > spec.maxLength) return showError('The default value is longer than the maximum length.');
      spec.multiselect = q<HTMLInputElement>('multi')?.checked || undefined;
      spec.checked = q<HTMLInputElement>('checked')?.checked || undefined;
      spec.required = q<HTMLInputElement>('required')?.checked || undefined;
      spec.readOnly = q<HTMLInputElement>('readonly')?.checked || undefined;
      const problem = await validate(spec);
      if (problem) return showError(problem);
      done(spec);
    });
    dlg.showModal();
    name.focus();
    name.select();
  });
}
