/** Image files → PDF pages (browser side: decoding, EXIF orientation, re-encoding). */
import type { ImageInput, ImagePageOptions } from './images-to-pdf';

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif';

export function isImageFile(f: File): boolean {
  return /^image\/(png|jpeg|webp|gif)$/.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name);
}

/** EXIF orientation of a JPEG (1 when absent or unreadable). */
export function jpegOrientation(b: Uint8Array): number {
  try {
    return readOrientation(b);
  } catch {
    return 1; // malformed EXIF: the browser can still decode the image
  }
}

function readOrientation(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0) !== 0xffd8) return 1;
  for (let i = 2; i + 4 < b.length; ) {
    const marker = v.getUint16(i);
    const len = v.getUint16(i + 2);
    if (marker === 0xffe1 && v.getUint32(i + 4) === 0x45786966) {
      const t = i + 10; // TIFF header
      const le = v.getUint16(t) === 0x4949;
      const u16 = (o: number) => v.getUint16(o, le);
      const ifd = t + v.getUint32(t + 4, le);
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 > b.length) break;
        if (u16(e) === 0x0112) return u16(e + 8);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return 1;
    i += 2 + len;
  }
  return 1;
}

/**
 * The JPEG without its metadata: EXIF/XMP (APP1, GPS position, camera serial…), other
 * application segments and comments. JFIF (APP0), the ICC profile (APP2) and Adobe colour
 * info (APP14) stay, as does everything from the image data on. Input that isn't a
 * well-formed JPEG header is returned unchanged.
 */
export function stripJpegMetadata(b: Uint8Array): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  for (;;) {
    if (i + 4 > b.length || b[i] !== 0xff) return b;
    const m = b[i + 1];
    if (m === 0xda) break; // start of scan: the rest is image data
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end > b.length) return b;
    const app = m >= 0xe0 && m <= 0xef;
    if (!((app && m !== 0xe0 && m !== 0xe2 && m !== 0xee) || m === 0xfe)) keep.push(b.subarray(i, end));
    i = end;
  }
  keep.push(b.subarray(i));
  const out = new Uint8Array(keep.reduce((n, k) => n + k.length, 0));
  let o = 0;
  for (const k of keep) {
    out.set(k, o);
    o += k.length;
  }
  return out;
}

/** Colour components in a JPEG's frame header (0 when there is none or it is unreadable). */
export function jpegComponents(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 0;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return 0;
    const m = b[i + 1];
    if (m === 0xd9 || m === 0xda) return 0;
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b[i + 9];
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return 0;
}

/** Bytes pdf-lib can embed, upright, with pixel dimensions. */
export async function prepareImage(file: File): Promise<ImageInput> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bmp = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' });
  const { width, height } = bmp;
  try {
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    if (isJpeg && jpegOrientation(bytes) === 1) return { bytes, type: 'jpeg', width, height };
    if (isPng) return { bytes, type: 'png', width, height };
    // Rotated JPEGs, WebP, GIF (first frame): draw upright and re-encode.
    const c = new OffscreenCanvas(width, height);
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    const blob = await c.convertToBlob(isJpeg ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), type: isJpeg ? 'jpeg' : 'png', width, height };
  } finally {
    bmp.close();
  }
}

/** A PDF with one page per image file. */
export async function imageFilesToPdf(files: File[], o: ImagePageOptions): Promise<Uint8Array> {
  const [lib, { imagesToPdf }] = await Promise.all([import('pdf-lib'), import('./images-to-pdf')]);
  const images: ImageInput[] = [];
  for (const f of files) images.push(await prepareImage(f));
  return imagesToPdf(lib, images, o);
}
