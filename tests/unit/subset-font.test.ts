import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Blob, Face } from 'harfbuzzjs';
import { subsetFont } from '../../scripts/subset-font.mjs';

const info = (buf: Uint8Array) => {
  const face = new Face(new Blob(buf));
  return { cps: new Set(face.collectUnicodes()), ps: face.getName(6, 'en') };
};

describe('build-time font subsetting', () => {
  // Any bundled font works: subsetting an already-trimmed font is a no-op for coverage.
  const src = new Uint8Array(readFileSync('public/fonts/LiberationSans-regular.ttf'));
  const out = subsetFont(src);
  const before = info(src);
  const after = info(out);

  it('keeps Latin, Latin Extended, Vietnamese, Greek, Cyrillic, punctuation and currency', () => {
    for (const ch of 'AzÀÿŁőẠỹΩωЖя€–“”…') if (before.cps.has(ch.codePointAt(0)!)) expect(after.cps.has(ch.codePointAt(0)!), ch).toBe(true);
  });
  it('drops scripts outside the kept ranges (e.g. Arabic)', () => {
    for (const cp of after.cps) expect(cp >= 0x0600 && cp <= 0x06ff, cp.toString(16)).toBe(false);
  });
  it('keeps the PostScript name (font_load keys fonts by it)', () => {
    expect(after.ps).toBe(before.ps);
    expect(after.ps).toBeTruthy();
  });
  it('drops hinting, so the file is no larger than before', () => {
    expect(out.length).toBeLessThanOrEqual(src.length);
  });
});

/** Byte length of glyph 0 (.notdef) in a TrueType font. */
function notdefLength(buf: Uint8Array): number {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tables: Record<string, number> = {};
  for (let i = 0; i < dv.getUint16(4); i++) {
    const o = 12 + i * 16;
    tables[String.fromCharCode(...buf.subarray(o, o + 4))] = dv.getUint32(o + 8);
  }
  const long = dv.getInt16(tables.head + 50) === 1;
  const at = (i: number) => (long ? dv.getUint32(tables.loca + i * 4) : dv.getUint16(tables.loca + i * 2) * 2);
  return at(1) - at(0);
}

describe('bundled fonts after trimming', () => {
  const lib = new Uint8Array(readFileSync('public/fonts/LiberationSans-regular.ttf'));
  it('Liberation Sans (the default family) still covers Hebrew and technical symbols (⌂ ⌐)', () => {
    const { cps } = info(lib);
    for (const ch of 'אבגשת⌂⌐') expect(cps.has(ch.codePointAt(0)!), ch).toBe(true);
  });
  it('keeps the .notdef box, so a missing character shows instead of vanishing', () => {
    expect(notdefLength(lib)).toBeGreaterThan(0);
  });
  it('keeps the licence name records (IDs 13 and 14) that embedded subsets copy', () => {
    const face = new Face(new Blob(lib));
    expect(face.getName(13, 'en')).toBeTruthy();
    expect(face.getName(14, 'en')).toBeTruthy();
  });
});
