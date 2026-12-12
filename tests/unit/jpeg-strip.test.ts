import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { jpegComponents, jpegOrientation, stripJpegMetadata } from '../../src/edit/image-files';

const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];

describe('stripJpegMetadata', () => {
  it('drops EXIF/XMP and comments, keeps JFIF, ICC, Adobe and the image', () => {
    const photo = new Uint8Array(readFileSync('tests/fixtures/photo.jpg'));
    const exif = seg(0xe1, [...new TextEncoder().encode('Exif\0\0GPS 51.5N')]);
    const icc = seg(0xe2, [...new TextEncoder().encode('ICC_PROFILE\0')]);
    const adobe = seg(0xee, [...new TextEncoder().encode('Adobe')]);
    const com = seg(0xfe, [...new TextEncoder().encode('secret')]);
    const input = new Uint8Array([0xff, 0xd8, ...exif, ...icc, ...adobe, ...com, ...photo.subarray(2)]);
    const out = stripJpegMetadata(input);
    const text = new TextDecoder('latin1').decode(out);
    expect(text).not.toContain('Exif');
    expect(text).not.toContain('secret');
    expect(text).toContain('ICC_PROFILE');
    expect(text).toContain('Adobe');
    expect(jpegComponents(out)).toBe(3);
    expect(out.subarray(-100)).toEqual(photo.subarray(-100));
    expect(out.length).toBe(stripJpegMetadata(photo).length + icc.length + adobe.length);
  });
  it('returns non-JPEG or truncated input unchanged', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    expect(stripJpegMetadata(png)).toBe(png);
    const cut = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x10, 0x00]);
    expect(stripJpegMetadata(cut)).toBe(cut);
    expect(jpegOrientation(stripJpegMetadata(cut))).toBe(1);
  });
});
