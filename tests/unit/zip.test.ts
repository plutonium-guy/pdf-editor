import { describe, expect, it } from 'vitest';
import { crc32, zipStore } from '../../src/ui/pages/zip';
import { everyN, parseRanges } from '../../src/ui/pages/ranges';

/** Minimal reader: walks the central directory and returns each entry's name and data. */
function readZip(z: Uint8Array) {
  const v = new DataView(z.buffer, z.byteOffset, z.byteLength);
  let eocd = z.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  expect(eocd).toBeGreaterThanOrEqual(0);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: { name: string; data: Uint8Array; crc: number; utf8: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extra = v.getUint16(p + 30, true);
    const comment = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nameLen));
    expect(method).toBe(0);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const lName = v.getUint16(local + 26, true);
    const lExtra = v.getUint16(local + 28, true);
    const start = local + 30 + lName + lExtra;
    out.push({ name, data: z.subarray(start, start + size), crc, utf8: (flags & 0x800) !== 0 });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

describe('zipStore', () => {
  it('zip round-trips through a minimal reader', () => {
    const files = [
      { name: 'a (pages 1-2).pdf', bytes: new TextEncoder().encode('%PDF-1.7 first') },
      { name: 'résumé.pdf', bytes: new Uint8Array([0, 1, 2, 255]) },
      { name: 'empty.pdf', bytes: new Uint8Array() },
    ];
    const entries = readZip(zipStore(files));
    expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
    entries.forEach((e, i) => {
      expect([...e.data]).toEqual([...files[i].bytes]);
      expect(e.crc).toBe(crc32(files[i].bytes));
      expect(e.utf8).toBe(true);
    });
  });

  it('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('parseRanges', () => {
  it('parses ranges and single pages into 0-based groups', () => {
    expect(parseRanges('1-3, 5', 6)).toEqual([[0, 1, 2], [4]]);
    expect(parseRanges(' 4-end ', 6)).toEqual([[3, 4, 5]]);
    expect(parseRanges('2,2-2', 3)).toEqual([[1], [1]]);
  });
  it('reports errors', () => {
    expect(parseRanges('3-1', 5)).toEqual({ error: 'Range 3-1 is backwards' });
    expect(parseRanges('1-9', 5)).toEqual({ error: 'Page 9 doesn’t exist (this PDF has 5 pages)' });
    expect(parseRanges('0', 5)).toEqual({ error: 'Page 0 doesn’t exist (this PDF has 5 pages)' });
    expect(parseRanges('  ', 5)).toEqual({ error: 'Enter page ranges, e.g. 1-3, 4' });
    expect(parseRanges('1-2, x', 5)).toEqual({ error: 'Can’t read “x”' });
  });
  it('everyN chunks the document', () => {
    expect(everyN(5, 2)).toEqual([[0, 1], [2, 3], [4]]);
    expect(everyN(3, 1)).toEqual([[0], [1], [2]]);
  });
});

describe('zipBlobs', () => {
  it('matches zipStore byte for byte', async () => {
    const { zipBlobs } = await import('../../src/ui/pages/zip');
    const files = [
      { name: 'a (page 1).jpg', bytes: new TextEncoder().encode('first image') },
      { name: 'résumé (page 2).png', bytes: new Uint8Array([0, 1, 2, 255]) },
    ];
    const blob = zipBlobs(files.map((f) => ({ name: f.name, blob: new Blob([f.bytes]), size: f.bytes.length, crc: crc32(f.bytes) })));
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(zipStore(files));
  });
  it('refuses archives over 4 GB (no ZIP64)', async () => {
    const { zipBlobs } = await import('../../src/ui/pages/zip');
    expect(() => zipBlobs([{ name: 'x', blob: new Blob([]), size: 2 ** 32, crc: 0 }])).toThrow(/4 GB/);
  });
});
