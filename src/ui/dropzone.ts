import { icon } from './icons';
import { IMAGE_ACCEPT } from '../edit/image-files';

export const MAX_BYTES = 200 * 1024 * 1024;

/**
 * Empty-state drop zone plus whole-window drag & drop. Calls `onFiles` with the dropped or
 * chosen files (in order). The hidden file input is reused by the top-bar Open button.
 */
export function createDropzone(onFiles: (files: File[]) => void): {
  el: HTMLElement;
  input: HTMLInputElement;
  setEngineState(state: 'loading' | 'ready' | 'failed', message?: string): void;
} {
  const el = document.createElement('section');
  el.className = 'dropzone';
  el.dataset.testid = 'dropzone';
  el.innerHTML = `
    <div class="dropzone-card">
      <div class="dropzone-art">${icon('file', 40)}</div>
      <h1>Free, private PDF editor</h1>
      <p class="muted">Drop a PDF here, or open one from your computer.<br/>Images become a new PDF. Files never leave this device.</p>
      <button class="btn primary large" type="button">${icon('open')}<span>Open file</span></button>
      <p class="engine-status muted small" role="status">Loading engine…</p>
    </div>`;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = `application/pdf,.pdf,${IMAGE_ACCEPT}`;
  input.multiple = true;
  input.hidden = true;
  el.append(input);
  // The static description in index.html (for search engines) sits under the card.
  const landing = document.getElementById('landing');
  if (landing) el.append(landing);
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
    setEngineState(state, message) {
      const st = el.querySelector<HTMLElement>('.engine-status')!;
      st.hidden = state === 'ready';
      st.textContent = state === 'failed' ? (message ?? 'The PDF engine failed to load.') : 'Loading engine…';
      st.setAttribute('role', state === 'failed' ? 'alert' : 'status');
      st.classList.toggle('error', state === 'failed');
      el.querySelector<HTMLButtonElement>('.btn.primary')!.disabled = state === 'failed';
    },
  };
}
