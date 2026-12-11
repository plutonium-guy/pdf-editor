/** Shared dialog for watermark, header & footer, page numbers and Bates numbering. */
import type { StampPosition, StampStyle } from '../../engine/protocol';
import { parseRanges } from '../pages/ranges';
import { SWATCHES } from '../annotate/tools';

export type StampMode = 'watermark' | 'header' | 'numbers' | 'bates';

export interface StampJob {
  /** Text per page index (tokens already resolved). */
  items: { page: number; text: string }[];
  style: StampStyle;
}

const TITLE: Record<StampMode, string> = {
  watermark: 'Watermark',
  header: 'Header & footer',
  numbers: 'Page numbers',
  bates: 'Bates numbering',
};

const POSITIONS: [StampPosition, string][] = [
  ['top-left', 'Top left'],
  ['top-center', 'Top centre'],
  ['top-right', 'Top right'],
  ['center', 'Centre'],
  ['bottom-left', 'Bottom left'],
  ['bottom-center', 'Bottom centre'],
  ['bottom-right', 'Bottom right'],
];

const FORMATS = ['{page}', 'Page {page}', 'Page {page} of {pages}', '{page} / {pages}'];

export function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Replaces {page} {pages} {date} {file} in `t` for page index `i`. */
export function fillTokens(t: string, i: number, pages: number, file: string): string {
  return t.replace(/\{page\}/g, String(i + 1)).replace(/\{pages\}/g, String(pages)).replace(/\{date\}/g, today()).replace(/\{file\}/g, file);
}

export function openStampDialog(mode: StampMode, pageCount: number, fileName: string, families: string[]): Promise<StampJob | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog stamp-tool-dialog';
  dlg.setAttribute('aria-labelledby', 'stamp-tool-t');
  const field = (label: string, html: string) => `<label class="field"><span>${label}</span>${html}</label>`;
  const body =
    mode === 'numbers'
      ? field('Format', `<select aria-label="Format">${FORMATS.map((f) => `<option>${f}</option>`).join('')}</select>`) + field('Start at', '<input class="text-input num" type="number" min="1" value="1" aria-label="Start at">')
      : mode === 'bates'
        ? field('Prefix', '<input class="text-input" aria-label="Prefix" value="" maxlength="20">') +
          field('Start at', '<input class="text-input num" type="number" min="0" value="1" aria-label="Start at">') +
          field('Digits', '<input class="text-input num" type="number" min="1" max="12" value="6" aria-label="Digits">') +
          field('Suffix', '<input class="text-input" aria-label="Suffix" value="" maxlength="20">')
        : field('Text', `<input class="text-input" aria-label="Text" value="${mode === 'watermark' ? 'CONFIDENTIAL' : ''}" maxlength="200">`) +
          (mode === 'header' ? '<p class="muted small">You can use {page}, {pages}, {date} and {file}.</p>' : '');
  const defPos: StampPosition = mode === 'watermark' ? 'center' : mode === 'header' ? 'top-center' : mode === 'numbers' ? 'bottom-center' : 'bottom-right';
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="stamp-tool-t"></h2>
      ${body}
      <div class="field-row">
        ${field('Position', `<select aria-label="Position">${POSITIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`)}
        ${field('Size', `<input class="text-input num" type="number" min="4" max="300" value="${mode === 'watermark' ? 64 : 10}" aria-label="Size">`)}
        ${mode === 'watermark' ? field('Angle', '<select aria-label="Angle"><option value="45">Diagonal</option><option value="0">Horizontal</option><option value="90">Vertical</option></select>') : ''}
      </div>
      <div class="field-row">
        ${field('Font', `<select aria-label="Font"><option value="">Helvetica</option>${families.map((f) => `<option>${f}</option>`).join('')}</select>`)}
        ${field('Opacity', `<input type="range" min="10" max="100" value="${mode === 'watermark' ? 30 : 100}" aria-label="Opacity">`)}
      </div>
      <div class="field"><span>Colour</span><div class="swatches" role="group" aria-label="Colour"></div></div>
      ${field('Pages', '<input class="text-input" aria-label="Pages" placeholder="All pages (or e.g. 1-3, 5)">')}
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Add to pages</button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = TITLE[mode];
  const q = <T extends HTMLElement>(l: string) => dlg.querySelector<T>(`[aria-label="${l}"]`)!;
  q<HTMLSelectElement>('Position').value = defPos;
  let color = mode === 'watermark' ? '#e5484d' : '#17181c';
  const sw = dlg.querySelector('.swatches')!;
  for (const [name, c] of SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.setProperty('--c', c);
    b.setAttribute('aria-label', name);
    b.setAttribute('aria-pressed', String(c === color));
    b.addEventListener('click', () => {
      color = c;
      for (const x of sw.children) x.setAttribute('aria-pressed', String(x === b));
    });
    sw.append(b);
  }
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: StampJob | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const fail = (m: string) => {
        error.textContent = m;
        error.hidden = false;
      };
      const rangeText = q<HTMLInputElement>('Pages').value.trim();
      let pages: number[];
      if (rangeText) {
        const r = parseRanges(rangeText, pageCount);
        if ('error' in r) return fail(r.error);
        pages = [...new Set(r.flat())].sort((a, b) => a - b);
      } else pages = [...Array(pageCount).keys()];
      let text: (i: number, k: number) => string;
      if (mode === 'numbers') {
        const fmt = q<HTMLSelectElement>('Format').value;
        const start = Math.max(1, Math.floor(Number(q<HTMLInputElement>('Start at').value) || 1));
        text = (_i, k) => fmt.replace(/\{page\}/g, String(start + k)).replace(/\{pages\}/g, String(start + pages.length - 1));
      } else if (mode === 'bates') {
        const prefix = q<HTMLInputElement>('Prefix').value;
        const suffix = q<HTMLInputElement>('Suffix').value;
        const start = Math.max(0, Math.floor(Number(q<HTMLInputElement>('Start at').value) || 0));
        const digits = Math.min(12, Math.max(1, Math.floor(Number(q<HTMLInputElement>('Digits').value) || 6)));
        text = (_i, k) => `${prefix}${String(start + k).padStart(digits, '0')}${suffix}`;
      } else {
        const t = q<HTMLInputElement>('Text').value.trim();
        if (!t) return fail('Enter the text to add.');
        text = (i) => fillTokens(t, i, pageCount, fileName);
      }
      const size = Number(q<HTMLInputElement>('Size').value);
      if (!(size >= 4 && size <= 300)) return fail('Size must be between 4 and 300.');
      done({
        items: pages.map((p, k) => ({ page: p, text: text(p, k) })),
        style: {
          position: q<HTMLSelectElement>('Position').value as StampPosition,
          size,
          color,
          opacity: Number(q<HTMLInputElement>('Opacity').value) / 100,
          rotation: mode === 'watermark' ? Number(q<HTMLSelectElement>('Angle').value) : 0,
          margin: 28,
          fontFamily: q<HTMLSelectElement>('Font').value || null,
          bold: mode === 'watermark',
        },
      });
    });
    dlg.showModal();
    dlg.querySelector<HTMLElement>('input, select')?.focus();
  });
}
