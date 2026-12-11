/** Saved signatures (this browser only) and image preparation for placing them. */
import type { ImageData as RgbaImage } from '../../engine/protocol';

export const STORAGE_KEY = 'pdf-editor.signatures';
export const MAX_SAVED = 10;
/** Longest side of a signature image sent to the engine. */
export const MAX_SIDE = 1200;
/** Upload pixels lighter than this in every channel become transparent. */
const WHITE = 235;

export interface SavedSignature {
  id: string;
  kind: 'drawn' | 'typed' | 'image';
  /** PNG, transparent background. */
  dataUrl: string;
  width: number;
  height: number;
  createdAt: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const valid = (s: unknown): s is SavedSignature => {
  const x = s as SavedSignature;
  return !!x && typeof x.id === 'string' && typeof x.dataUrl === 'string' && x.dataUrl.startsWith('data:image/')
    && typeof x.width === 'number' && typeof x.height === 'number' && typeof x.createdAt === 'number';
};

/** Newest first, at most MAX_SAVED. Unreadable data reads as no signatures. */
export function loadSignatures(store: Store = localStorage): SavedSignature[] {
  try {
    const raw = JSON.parse(store.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(raw) || !raw.every(valid)) return [];
    return [...raw].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_SAVED);
  } catch {
    return [];
  }
}

function write(list: SavedSignature[], store: Store): boolean {
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false; // storage full or disabled: the signature can still be placed this session
  }
}

/** Returns false if the browser refused to store it. */
export function saveSignature(s: SavedSignature, store: Store = localStorage): boolean {
  const list = [s, ...loadSignatures(store).filter((x) => x.id !== s.id)].slice(0, MAX_SAVED);
  return write(list, store);
}

export function deleteSignature(id: string, store: Store = localStorage): void {
  write(loadSignatures(store).filter((x) => x.id !== id), store);
}

/** Size scaled down (never up) so the longest side is at most `max`. */
export function fitSize(w: number, h: number, max = MAX_SIDE): [number, number] {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** Bounding box `[x, y, w, h]` of non-transparent pixels, or null if all transparent. */
export function trimBox(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number): [number, number, number, number] | null {
  let [l, t, r, b] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 8) {
        if (x < l) l = x;
        if (x > r) r = x;
        if (y < t) t = y;
        if (y > b) b = y;
      }
    }
  }
  return r < 0 ? null : [l, t, r - l + 1, b - t + 1];
}

/** Makes near-white pixels transparent (scanned / photographed signatures on paper). */
export function whitenBackground(rgba: Uint8Array | Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] > WHITE && rgba[i + 1] > WHITE && rgba[i + 2] > WHITE) rgba[i + 3] = 0;
  }
}

function canvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  [c.width, c.height] = [w, h];
  return c;
}

/**
 * Downscales `src` (w×h) so its longest side ≤ 1200 px, optionally whitens the background,
 * then trims transparent margins. Returns null if nothing is drawn.
 */
export async function prepareSignatureImage(
  src: CanvasImageSource,
  w: number,
  h: number,
  opts: { whiten?: boolean } = {},
): Promise<RgbaImage | null> {
  const [fw, fh] = fitSize(w, h);
  const c = canvas(fw, fh);
  const g = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  g.drawImage(src, 0, 0, fw, fh);
  const data = g.getImageData(0, 0, fw, fh).data;
  if (opts.whiten) whitenBackground(data);
  const box = trimBox(data, fw, fh);
  if (!box) return null;
  const [x, y, tw, th] = box;
  const rgba = new Uint8Array(tw * th * 4);
  for (let row = 0; row < th; row++) {
    const from = ((y + row) * fw + x) * 4;
    rgba.set(data.subarray(from, from + tw * 4), row * tw * 4);
  }
  return { width: tw, height: th, rgba };
}

/** PNG data URL of an RGBA image. */
export async function toDataUrl(img: RgbaImage): Promise<string> {
  const c = document.createElement('canvas');
  [c.width, c.height] = [img.width, img.height];
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
  return c.toDataURL('image/png');
}

/** RGBA pixels of a saved signature. */
export async function decodeSignature(s: SavedSignature): Promise<RgbaImage> {
  const img = new Image();
  img.src = s.dataUrl;
  await img.decode();
  const c = canvas(img.naturalWidth, img.naturalHeight);
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data;
  return { width: img.naturalWidth, height: img.naturalHeight, rgba: new Uint8Array(d.buffer, d.byteOffset, d.byteLength) };
}
