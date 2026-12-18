/**
 * Lossy image compression for Compress…: re-encodes the PDF's 8-bit grey/RGB raster images
 * as JPEG, downscaled to at most `dpi` across the largest page that shows them. Works on the
 * saved bytes with pdf-lib, so page content is never rewritten (text can't move). An image
 * is replaced only when the JPEG is clearly smaller; anything unusual (masks, palettes,
 * CMYK, other bit depths and filters) is left as it is.
 */
import type { PDFDocument, PDFDict, PDFRef, PDFRawStream } from 'pdf-lib';
import type { PdfLib } from './objects';
import { stripJpegMetadata } from './image-files';

export interface ImageCompression {
  dpi: number;
  /** JPEG quality, 0–1. */
  quality: number;
}

export const LEVELS: Record<'balanced' | 'small', ImageCompression> = {
  balanced: { dpi: 150, quality: 0.75 },
  small: { dpi: 96, quality: 0.6 },
};

/** Largest image decoded (pixels): 40 MP is 160 MB of RGBA, about what a phone tab can spare. */
const MAX_DECODE_PIXELS = 40_000_000;

export function fitsInMemory(w: number, h: number): boolean {
  return w * h <= MAX_DECODE_PIXELS;
}

/** Keep a re-encoded image only below this share of its current size. */
const WORTH_IT = 0.8;

/** Undoes PNG row predictors (Predictor ≥ 10) in place-sized output. */
export function unpredictPng(data: Uint8Array, colors: number, columns: number): Uint8Array {
  const bpp = colors;
  const row = colors * columns;
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (row + 1)];
    const src = y * (row + 1) + 1;
    const dst = y * row;
    for (let x = 0; x < row; x++) {
      const raw = data[src + x];
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[dst - row + x] : 0;
      const c = x >= bpp && y > 0 ? out[dst - row + x - bpp] : 0;
      let v: number;
      if (type === 1) v = raw + a;
      else if (type === 2) v = raw + b;
      else if (type === 3) v = raw + ((a + b) >> 1);
      else if (type === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else v = raw;
      out[dst + x] = v & 0xff;
    }
  }
  return out;
}

type Found = { ref: PDFRef; longSide: number };

/** Image XObjects reachable from pages (content, nested forms, annotation appearances),
 * each with the longest side (points) of the largest page that shows it. */
function findImages(lib: PdfLib, pdf: PDFDocument): Map<string, Found> {
  const { PDFName, PDFDict, PDFRef, PDFStream } = lib;
  const found = new Map<string, Found>();
  const seen = new Set<string>();
  const visitResources = (res: unknown, longSide: number) => {
    const r = pdf.context.lookup(res as PDFRef);
    if (!(r instanceof PDFDict)) return;
    const xobjs = r.lookup(PDFName.of('XObject'));
    if (!(xobjs instanceof PDFDict)) return;
    for (const [, v] of xobjs.entries()) {
      if (!(v instanceof PDFRef)) continue;
      visitXObject(v, longSide);
    }
  };
  const visitXObject = (ref: PDFRef, longSide: number) => {
    const obj = pdf.context.lookup(ref);
    if (!(obj instanceof PDFStream)) return;
    const sub = obj.dict.get(PDFName.of('Subtype'));
    const key = ref.toString();
    if (sub === PDFName.of('Image')) {
      const f = found.get(key);
      if (!f || f.longSide < longSide) found.set(key, { ref, longSide });
    } else if (sub === PDFName.of('Form')) {
      const k = `${key}@${longSide}`;
      if (seen.has(k)) return;
      seen.add(k);
      visitResources(obj.dict.get(PDFName.of('Resources')), longSide);
    }
  };
  const visitAppearance = (ap: unknown, longSide: number) => {
    if (ap instanceof PDFRef) {
      const o = pdf.context.lookup(ap);
      if (o instanceof PDFStream) return visitXObject(ap, longSide);
      if (o instanceof PDFDict) for (const [, v] of o.entries()) visitAppearance(v, longSide);
    } else if (ap instanceof PDFDict) {
      for (const [, v] of ap.entries()) visitAppearance(v, longSide);
    }
  };
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    const longSide = Math.max(width, height);
    visitResources(page.node.Resources(), longSide);
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const ap = a.lookup(PDFName.of('AP'));
      if (ap instanceof PDFDict) for (const [, v] of ap.entries()) visitAppearance(v, longSide);
    }
  }
  return found;
}

/** Colour components the image's colour space has, when it is one we can re-encode. */
function components(lib: PdfLib, dict: PDFDict): { n: number; keepSpace: boolean } | null {
  const { PDFName, PDFArray, PDFStream, PDFNumber } = lib;
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs === PDFName.of('DeviceRGB')) return { n: 3, keepSpace: true };
  if (cs === PDFName.of('DeviceGray')) return { n: 1, keepSpace: false };
  if (cs instanceof PDFArray && cs.size() === 2 && cs.lookup(0) === PDFName.of('ICCBased')) {
    const icc = cs.lookup(1);
    const n = icc instanceof PDFStream ? icc.dict.lookup(PDFName.of('N')) : null;
    const v = n instanceof PDFNumber ? n.asNumber() : 0;
    if (v === 3) return { n: 3, keepSpace: true };
    if (v === 1) return { n: 1, keepSpace: false };
  }
  return null;
}

/** RGBA pixels of an image stream, or null when it's a kind we don't handle. */
async function decode(lib: PdfLib, stream: PDFRawStream, n: number, w: number, h: number): Promise<ImageBitmap | null> {
  const { PDFName, PDFArray, PDFDict, PDFNumber } = lib;
  const filter = stream.dict.lookup(PDFName.of('Filter'));
  const one = filter instanceof PDFArray ? (filter.size() === 1 ? filter.lookup(0) : null) : filter;
  if (one === PDFName.of('DCTDecode')) {
    if (n !== 3 && n !== 1) return null;
    // PDF readers ignore a JPEG's EXIF orientation and own colour profile; so must we.
    const jpeg = stripJpegMetadata(stream.contents) as Uint8Array<ArrayBuffer>;
    return createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' });
  }
  if (one !== PDFName.of('FlateDecode')) return null;
  let parms = stream.dict.lookup(PDFName.of('DecodeParms'));
  if (parms instanceof PDFArray) parms = parms.lookup(0);
  const num = (k: string, d: number) => {
    const v = parms instanceof PDFDict ? parms.lookup(PDFName.of(k)) : null;
    return v instanceof PDFNumber ? v.asNumber() : d;
  };
  const predictor = num('Predictor', 1);
  if (predictor !== 1 && predictor < 10) return null;
  let data = lib.decodePDFRawStream(stream).decode();
  if (predictor >= 10) {
    if (num('Colors', 1) !== n || num('BitsPerComponent', 8) !== 8 || num('Columns', 1) !== w) return null;
    data = unpredictPng(data, n, w);
  }
  if (data.length < w * h * n) return null;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += n) {
    const o = i * 4;
    if (n === 3) [rgba[o], rgba[o + 1], rgba[o + 2]] = [data[j], data[j + 1], data[j + 2]];
    else rgba[o] = rgba[o + 1] = rgba[o + 2] = data[j];
    rgba[o + 3] = 255;
  }
  return createImageBitmap(new ImageData(rgba, w, h), { colorSpaceConversion: 'none' });
}

async function toJpeg(bmp: ImageBitmap, w: number, h: number, quality: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer());
}

/** Re-encodes the document's images (see the module comment). `onProgress` gets (done, total). */
export async function compressImages(
  lib: PdfLib,
  bytes: Uint8Array,
  level: ImageCompression,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<{ bytes: Uint8Array; changed: number }> {
  const { PDFName, PDFNumber, PDFRawStream, PDFBool } = lib;
  const pdf = await lib.PDFDocument.load(bytes, { updateMetadata: false });
  const images = [...findImages(lib, pdf).values()];
  let changed = 0;
  for (let k = 0; k < images.length; k++) {
    onProgress(k, images.length);
    // Let the page breathe between images.
    await new Promise((r) => setTimeout(r, 0));
    const { ref, longSide } = images[k];
    const stream = pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    const d = stream.dict;
    const num = (key: string) => {
      const v = d.lookup(PDFName.of(key));
      return v instanceof PDFNumber ? v.asNumber() : 0;
    };
    const [w, h] = [num('Width'), num('Height')];
    if (!w || !h || num('BitsPerComponent') !== 8 || !fitsInMemory(w, h)) continue;
    if (d.lookup(PDFName.of('ImageMask')) === PDFBool.True || d.has(PDFName.of('Mask')) || d.has(PDFName.of('Decode'))) continue;
    const comp = components(lib, d);
    if (!comp) continue;
    const limit = Math.max(16, Math.ceil((longSide / 72) * level.dpi));
    const k2 = Math.min(1, limit / Math.max(w, h));
    const isJpeg = d.lookup(PDFName.of('Filter'))?.toString().includes('DCTDecode');
    if (isJpeg && k2 >= 1) continue; // already JPEG at a sensible resolution
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await decode(lib, stream, comp.n, w, h);
      if (!bmp || bmp.width !== w || bmp.height !== h) continue;
      const [nw, nh] = [Math.max(1, Math.round(w * k2)), Math.max(1, Math.round(h * k2))];
      const jpeg = await toJpeg(bmp, nw, nh, level.quality);
      if (jpeg.length > stream.contents.length * WORTH_IT) continue;
      const nd = d.clone(pdf.context);
      for (const key of ['Filter', 'DecodeParms', 'Length', 'Width', 'Height', 'BitsPerComponent']) nd.delete(PDFName.of(key));
      if (!comp.keepSpace) nd.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
      nd.set(PDFName.of('Width'), PDFNumber.of(nw));
      nd.set(PDFName.of('Height'), PDFNumber.of(nh));
      nd.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
      nd.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
      pdf.context.assign(ref, PDFRawStream.of(nd, jpeg));
      changed++;
    } catch {
      // An image the browser can't decode stays as it is.
    } finally {
      bmp?.close();
    }
  }
  onProgress(images.length, images.length);
  if (!changed) return { bytes, changed };
  return { bytes: await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }), changed };
}
