import { icon } from './icons';

export const MAX_BYTES = 200 * 1024 * 1024;

/**
 * Empty-state drop zone plus whole-window drag & drop. Calls `onFiles` with the dropped or
 * chosen files (in order). The hidden file input is reused by the top-bar Open button.
 */
export function createDropzone(onFiles: (files: File[]) => void): {
  el: HTMLElement;
  input: HTMLInputElement;
  setEngineReady(ready: boolean): void;
} {
  const el = document.createElement('section');
  el.className = 'dropzone';
  el.dataset.testid = 'dropzone';
  el.innerHTML = `
    <div class="dropzone-card">
      <div class="dropzone-art">${icon('file', 40)}</div>
      <h1>Edit PDFs privately</h1>
      <p class="muted">Drop a PDF here, or open one from your computer.<br/>Files never leave this device.</p>
      <button class="btn primary large" type="button">${icon('open')}<span>Open file</span></button>
      <p class="engine-status muted small" aria-live="polite">Loading engine…</p>
    </div>`;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/pdf,.pdf';
  input.multiple = true;
  input.hidden = true;
  el.append(input);
  el.querySelector('button')!.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) onFiles(files);
  });

  // Accept drops anywhere in the window.
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...(e.dataTransfer.types ?? [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', (e) => {
    document.body.classList.remove('dragging');
    const files = [...((e as DragEvent).dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    onFiles(files);
  });

  return {
    el,
    input,
    setEngineReady(ready) {
      el.querySelector<HTMLElement>('.engine-status')!.hidden = ready;
    },
  };
}
