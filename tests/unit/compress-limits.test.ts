import { describe, it, expect } from 'vitest';
import { fitsInMemory } from '../../src/edit/compress-images';

describe('compress memory guard', () => {
  it('decodes images up to 40 megapixels', () => {
    expect(fitsInMemory(8000, 5000)).toBe(true);
  });
  it('skips larger images, which would need hundreds of MB to decode', () => {
    expect(fitsInMemory(8000, 5001)).toBe(false);
    expect(fitsInMemory(20000, 20000)).toBe(false);
  });
});
