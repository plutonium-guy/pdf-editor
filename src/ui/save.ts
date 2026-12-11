import type { App } from './app';
import { showToast } from './toast';

/** Downloads the current document as "{same name}.pdf". */
export async function saveDocument(app: App): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  // Password-protected files are saved with their original password (PDFium keeps the
  // security handler), so no warning is needed.
  let bytes: Uint8Array;
  try {
    const saved = await (await app.getEngine()).save();
    bytes = saved.bytes;
    // Deleted foreign annotations are gone from the file now; their undo entries can't apply.
    app.history.dropIds(saved.purged);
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
