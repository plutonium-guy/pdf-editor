import { describe, expect, it } from 'vitest';
import { jpegOrientation } from '../../src/edit/image-files';

/** SOI + APP1 Exif with one IFD0 entry (Orientation = o), then SOS. */
function jpeg(o: number, le: boolean): Uint8Array {
  const tiff = new DataView(new ArrayBuffer(8 + 2 + 12 + 4));
  tiff.setUint16(0, le ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, le);
  tiff.setUint32(4, 8, le);
  tiff.setUint16(8, 1, le);
  tiff.setUint16(10, 0x0112, le);
  tiff.setUint16(12, 3, le);
  tiff.setUint32(14, 1, le);
  tiff.setUint16(18, o, le);
  const body = [...new TextEncoder().encode('Exif\0\0'), ...new Uint8Array(tiff.buffer)];
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, 0xff, 0xda, 0, 2]);
}

describe('jpegOrientation', () => {
  it('reads big- and little-endian EXIF', () => {
    expect(jpegOrientation(jpeg(6, false))).toBe(6);
    expect(jpegOrientation(jpeg(3, true))).toBe(3);
  });
  it('defaults to 1', () => {
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(jpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
  });
  it('malformed EXIF falls back to 1 instead of throwing', () => {
    const j = jpeg(6, false);
    expect(jpegOrientation(j.subarray(0, 20))).toBe(1); // cut inside the EXIF block
    const bad = j.slice();
    new DataView(bad.buffer).setUint32(10 + 4 + 4, 0x7fffffff, false); // IFD offset far past the end
    expect(jpegOrientation(bad)).toBe(1);
  });
});
