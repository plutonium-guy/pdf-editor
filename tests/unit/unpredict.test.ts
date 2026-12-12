import { describe, expect, it } from 'vitest';
import { unpredictPng } from '../../src/edit/compress-images';

describe('unpredictPng', () => {
  it('undoes None, Sub, Up, Average and Paeth rows', () => {
    // 2 pixels × 1 component per row.
    const rows = [
      [0, 10, 20], // None
      [1, 5, 3], // Sub: 5, 8
      [2, 1, 1], // Up: 6, 9
      [3, 2, 2], // Average: a=0,b=6 → 3+2=5; a=5,b=9 → 7+2=9
      [4, 1, 1], // Paeth: x0 (a=0,b=5,c=0 → b) 6; x1 (a=6,b=9,c=5 → p=10: pa=4,pb=1,pc=5 → b) 10
    ];
    expect([...unpredictPng(new Uint8Array(rows.flat()), 1, 2)]).toEqual([10, 20, 5, 8, 6, 9, 5, 9, 6, 10]);
  });
  it('wraps around at 256', () => {
    expect([...unpredictPng(new Uint8Array([1, 200, 100]), 1, 2)]).toEqual([200, 44]);
  });
});
