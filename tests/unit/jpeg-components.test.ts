import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { jpegComponents } from '../../src/edit/image-files';

/** SOI, a SOF0 header with `n` components, SOS. */
const sof = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 8 + 3 * n, 8, 0, 10, 0, 10, n, ...Array(3 * n).fill(0), 0xff, 0xda, 0, 2]);

describe('jpegComponents', () => {
  it('reads the frame header', () => {
    expect(jpegComponents(sof(3))).toBe(3);
    expect(jpegComponents(sof(4))).toBe(4);
    expect(jpegComponents(new Uint8Array(readFileSync('tests/fixtures/photo.jpg')))).toBe(3);
  });
  it('is 0 when there is no frame header', () => {
    expect(jpegComponents(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(0);
    expect(jpegComponents(new Uint8Array([0x89, 0x50]))).toBe(0);
    expect(jpegComponents(sof(3).subarray(0, 9))).toBe(0);
  });
});
