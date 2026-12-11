import { describe, expect, it } from 'vitest';
import {
  deleteSignature, fitSize, loadSignatures, saveSignature, STORAGE_KEY, trimBox, whitenBackground, type SavedSignature,
} from '../../src/ui/sign/signatures';

class MemStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

const sig = (n: number): SavedSignature => ({ id: `s${n}`, kind: 'drawn', dataUrl: 'data:image/png;base64,', width: 10, height: 5, createdAt: n });

describe('signature images', () => {
  it('prepareSignatureImage downsizes: fitSize 6000×4000 → 1200×800', () => {
    expect(fitSize(6000, 4000)).toEqual([1200, 800]);
    expect(fitSize(4000, 6000)).toEqual([800, 1200]);
    expect(fitSize(300, 100)).toEqual([300, 100]);
  });

  it('trims transparent margins', () => {
    const w = 10, h = 6;
    const rgba = new Uint8Array(w * h * 4);
    for (const [x, y] of [[3, 2], [6, 4]]) rgba[(y * w + x) * 4 + 3] = 255;
    expect(trimBox(rgba, w, h)).toEqual([3, 2, 4, 3]);
    expect(trimBox(new Uint8Array(w * h * 4), w, h)).toBeNull();
  });

  it('upload whitening makes white transparent', () => {
    const rgba = new Uint8Array([250, 240, 236, 255, 20, 20, 20, 255, 240, 240, 200, 255]);
    whitenBackground(rgba);
    expect(rgba[3]).toBe(0);
    expect(rgba[7]).toBe(255);
    expect(rgba[11]).toBe(255);
  });
});

describe('saved signatures', () => {
  it('loadSignatures caps at 10 newest first', () => {
    const s = new MemStorage();
    for (let i = 1; i <= 12; i++) saveSignature(sig(i), s);
    const list = loadSignatures(s);
    expect(list).toHaveLength(10);
    expect(list[0].id).toBe('s12');
    expect(list[9].id).toBe('s3');
  });

  it('delete removes one; bad storage data reads as empty', () => {
    const s = new MemStorage();
    saveSignature(sig(1), s);
    saveSignature(sig(2), s);
    deleteSignature('s1', s);
    expect(loadSignatures(s).map((x) => x.id)).toEqual(['s2']);
    s.setItem(STORAGE_KEY, '{nope');
    expect(loadSignatures(s)).toEqual([]);
    s.setItem(STORAGE_KEY, JSON.stringify([{ id: 1 }]));
    expect(loadSignatures(s)).toEqual([]);
  });

  it('saving survives a full storage (quota) without throwing', () => {
    const s = new MemStorage();
    s.setItem = () => { throw new Error('QuotaExceededError'); };
    expect(saveSignature(sig(1), s)).toBe(false);
  });
});
