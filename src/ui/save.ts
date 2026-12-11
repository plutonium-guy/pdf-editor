import type { App } from './app';
import { confirmDialog } from './confirm-dialog';
import { showToast } from './toast';

export const SAVE_UNENCRYPTED_WARNING = 'Saved copy will not be password-protected.';

/** Downloads the current document as "{same name}.pdf". */
export async function saveDocument(app: App): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  if (doc.info.encrypted) {
    const ok = await confirmDialog({
      title: SAVE_UNENCRYPTED_WARNING,
      body: 'Password protection is not kept when saving. Keep the original if you still need it protected.',
      confirm: 'Save anyway',
    });
    if (!ok) return;
  }
  let bytes: Uint8Array;
  try {
    bytes = await (await app.getEngine()).save();
  } catch (e) {
    showToast(`Couldn't save: ${(e as { message?: string }).message ?? e}`, 'error');
    return;
  }
  const name = /\.pdf$/i.test(doc.name) ? doc.name : `${doc.name}.pdf`;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  app.markSaved();
}

export function setupSave(app: App): void {
  app.saveButton.addEventListener('click', () => void saveDocument(app));
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (app.doc) void saveDocument(app);
    }
  });
}
