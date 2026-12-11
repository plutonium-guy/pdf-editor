/** Light/dark theme: follows the system unless the user picked one (stored locally). */
export type Theme = 'light' | 'dark';
const KEY = 'pdf-editor.theme';

const media = () => window.matchMedia('(prefers-color-scheme: dark)');

function apply(): void {
  const stored = localStorage.getItem(KEY) as Theme | null;
  document.documentElement.dataset.theme = stored ?? (media().matches ? 'dark' : 'light');
}

export function initTheme(): void {
  apply();
  media().addEventListener('change', apply);
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme as Theme;
}

/** Flips the theme and remembers the choice. */
export function toggleTheme(): void {
  localStorage.setItem(KEY, currentTheme() === 'dark' ? 'light' : 'dark');
  apply();
}
