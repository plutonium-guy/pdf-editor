/** Builds a PDF from images, one page each (pdf-lib, lazy-loaded by callers). */
import type { PdfLib } from './objects';

export interface ImageInput {
  bytes: Uint8Array;
  /** JPEG is embedded as is; everything else must already be PNG. */
  type: 'jpeg' | 'png';
  /** Pixels. */
  width: number;
  height: number;
}

export interface ImagePageOptions {
  /** 'fit': the page is the image at 72 dpi. */
  size: 'fit' | 'a4' | 'letter';
  orientation: 'auto' | 'portrait' | 'landscape';
  /** Points, inside the page (ignored for 'fit'). */
  margin: number;
}

const SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;

/** Page size and the image's rect on it ([x, y, w, h], PDF points, bottom-left origin). */
export function placeImage(w: number, h: number, o: ImagePageOptions): { page: [number, number]; rect: [number, number, number, number] } {
  if (o.size === 'fit') return { page: [w, h], rect: [0, 0, w, h] };
  const [pw0, ph0] = SIZES[o.size];
  const landscape = o.orientation === 'landscape' || (o.orientation === 'auto' && w > h);
  const [pw, ph] = landscape ? [ph0, pw0] : [pw0, ph0];
  const bw = pw - 2 * o.margin, bh = ph - 2 * o.margin;
  const s = Math.min(bw / w, bh / h);
  const [iw, ih] = [w * s, h * s];
  return { page: [pw, ph], rect: [(pw - iw) / 2, (ph - ih) / 2, iw, ih] };
}

export async function imagesToPdf(lib: PdfLib, images: ImageInput[], o: ImagePageOptions): Promise<Uint8Array> {
  const pdf = await lib.PDFDocument.create();
  for (const img of images) {
    const embedded = img.type === 'jpeg' ? await pdf.embedJpg(img.bytes) : await pdf.embedPng(img.bytes);
    const { page, rect } = placeImage(img.width, img.height, o);
    pdf.addPage(page).drawImage(embedded, { x: rect[0], y: rect[1], width: rect[2], height: rect[3] });
  }
  return pdf.save();
}
