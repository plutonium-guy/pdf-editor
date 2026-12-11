/** Single transient message at the bottom of the screen. */
let el: HTMLElement | null = null;
let timer = 0;

export function showToast(text: string, kind: 'info' | 'error' = 'info'): void {
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.dataset.testid = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  el.textContent = text;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(timer);
  timer = window.setTimeout(() => el?.classList.remove('show'), 5000);
}
