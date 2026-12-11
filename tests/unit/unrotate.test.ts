import { describe, expect, it } from 'vitest';
import { rotateRectangle } from 'pdf-lib';
import { unrotate } from '../../src/ui/forms/create';

describe('unrotate', () => {
  it('inverts pdf-lib rotateRectangle for every quarter turn', () => {
    const r = { x: 100, y: 200, width: 150, height: 30 };
    for (const a of [0, 90, 180, 270] as const) {
      expect(rotateRectangle(unrotate(r, a), 0, a)).toEqual(r);
    }
  });
});
