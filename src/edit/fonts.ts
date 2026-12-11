/**
 * Bundled fonts (public/fonts, see scripts/fetch-fonts.mjs). Font files are fetched on first
 * use only, then handed to the engine once per document so text can embed them.
 */
import type { Engine } from '../engine/client';

export type FontStyle = 'regular' | 'bold' | 'italic' | 'bolditalic';

export interface FontFamily {
  family: string;
  category: 'sans' | 'serif' | 'mono' | 'script';
  files: Partial<Record<FontStyle, string>>;
}

export const styleOf = (bold: boolean, italic: boolean): FontStyle =>
  bold ? (italic ? 'bolditalic' : 'bold') : italic ? 'italic' : 'regular';

/** Family used for new text when none is chosen (metric-compatible with Arial). */
export const DEFAULT_FAMILY = 'Liberation Sans';

export class FontLibrary {
  private manifest: Promise<FontFamily[]> | null = null;
  private files = new Map<string, Promise<ArrayBuffer>>();
  /** Per engine instance (a restarted engine starts document ids from 1 again). */
  private loaded = new WeakMap<object, Set<string>>();

  constructor(
    private base: string,
    private fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {}

  families(): Promise<FontFamily[]> {
    this.manifest ??= this.fetchFn(this.base + 'fonts.json')
      .then((r) => (r.ok ? (r.json() as Promise<FontFamily[]>) : []))
      .catch(() => {
        this.manifest = null;
        return [];
      });
    return this.manifest;
  }

  /** URL of a family's file for a style (falls back to regular). */
  async url(family: string, bold = false, italic = false): Promise<string | null> {
    const f = (await this.families()).find((x) => x.family === family);
    const file = f?.files[styleOf(bold, italic)] ?? f?.files.regular;
    return file ? this.base + file : null;
  }

  /** Makes `family` in this style available to the engine's active document. False if unknown. */
  async ensure(engine: Pick<Engine, 'fontLoad' | 'activeDoc'>, family: string, bold: boolean, italic: boolean): Promise<boolean> {
    const key = `${family}|${styleOf(bold, italic)}`;
    const docKey = `${engine.activeDoc}:${key}`;
    let done = this.loaded.get(engine);
    if (!done) this.loaded.set(engine, (done = new Set()));
    if (done.has(docKey)) return true;
    const url = await this.url(family, bold, italic);
    if (!url) return false;
    let file = this.files.get(url);
    if (!file) {
      file = this.fetchFn(url).then((r) => {
        if (!r.ok) throw new Error(`font ${url}: HTTP ${r.status}`);
        return r.arrayBuffer();
      });
      file.catch(() => this.files.delete(url));
      this.files.set(url, file);
    }
    const bytes = await file;
    await engine.fontLoad(key, bytes.slice(0));
    done.add(docKey);
    return true;
  }
}
