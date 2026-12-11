import type { App } from './app';
import { showToast } from './toast';

/** Session-wide save options (the Forms tab's "Flatten when saving"). */
export const saveSettings = { flatten: false };

/** Downloads the current document as "{same name}.pdf". */
export async function saveDocument(app: App, opts: { transform?: (bytes: Uint8Array) => Promise<Uint8Array> } = {}): Promise<void> {
  const doc = app.doc;
  if (!doc) return;
  if (app.beforeSave && !(await app.beforeSave())) return;
  // Password-protected files are saved with their original password (PDFium keeps the
  // security handler), so no warning is needed.
  // Commit a comment or text box still being typed; its change is queued before the save.
  const active = document.activeElement as HTMLElement | null;
  if (active && app.root.contains(active) && active.matches('textarea, input[type=text]')) active.blur();
  let bytes: Uint8Array;
  let point = 0;
  const flatten = saveSettings.flatten && doc.info.hasForm;
  try {
    const engine = await app.getEngine();
    bytes = await app.history.run(async () => {
      const saved = await engine.save({ flatten });
      // Deleted foreign annotations are gone from the file now; their undo entries can't apply.
      app.history.dropIds(saved.purged);
      point = app.history.checkpoint();
      return saved.bytes;
    });
  } catch (e) {
    showToast(`Couldn't save: ${(e as { message?: string }).message ?? e}`, 'error');
    return;
  }
  if (opts.transform) {
    try {
      bytes = await opts.transform(bytes);
    } catch (e) {
      showToast(`Couldn't finish: ${(e as { message?: string }).message ?? e}`, 'error');
      return;
    }
  }
  downloadBytes(bytes, /\.pdf$/i.test(doc.name) ? doc.name : `${doc.name}.pdf`);
  // Only now is the document saved (a failed transform downloads nothing).
  app.history.markCleanAt(point);
  if (flatten) showToast('Saved with form fields flattened');
}

/** Triggers a browser download of `bytes`. */
export function downloadBytes(bytes: Uint8Array, name: string, type = 'application/pdf'): void {
  downloadBlob(new Blob([bytes as BlobPart], { type }), name);
}

/** Triggers a browser download of `blob` (no copy into memory). */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** File name without the .pdf extension. */
export function baseName(name: string): string {
  return name.replace(/\.pdf$/i, '');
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
