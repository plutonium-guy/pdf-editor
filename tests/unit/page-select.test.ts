import { describe, expect, it } from 'vitest';
import { PageSelection, reorder } from '../../src/ui/pages/page-selection';

const sel = (s: PageSelection) => [...s.selected].sort((a, b) => a - b);
const none = { shift: false, meta: false };

describe('PageSelection', () => {
  it('click selects one', () => {
    const s = new PageSelection();
    s.click(2, none);
    s.click(4, none);
    expect(sel(s)).toEqual([4]);
    expect(s.anchor).toBe(4);
  });

  it('shift extends from anchor', () => {
    const s = new PageSelection();
    s.click(5, none);
    s.click(2, { shift: true, meta: false });
    expect(sel(s)).toEqual([2, 3, 4, 5]);
    s.click(7, { shift: true, meta: false });
    expect(sel(s)).toEqual([5, 6, 7]);
    expect(s.anchor).toBe(5);
  });

  it('meta toggles', () => {
    const s = new PageSelection();
    s.click(1, none);
    s.click(3, { shift: false, meta: true });
    s.click(1, { shift: false, meta: true });
    expect(sel(s)).toEqual([3]);
    expect(s.anchor).toBe(1);
  });

  it('select all, clear and clamp', () => {
    const s = new PageSelection();
    s.all(4);
    expect(sel(s)).toEqual([0, 1, 2, 3]);
    s.clamp(2);
    expect(sel(s)).toEqual([0, 1]);
    s.clear();
    expect(sel(s)).toEqual([]);
    expect(s.anchor).toBeNull();
  });
});

describe('reorder', () => {
  it('moves the selected pages, in order, to the gap before `to`', () => {
    expect(reorder(5, [3], 0)).toEqual([3, 0, 1, 2, 4]);
    expect(reorder(5, [0, 2], 5)).toEqual([1, 3, 4, 0, 2]);
    expect(reorder(5, [1, 3], 3)).toEqual([0, 2, 1, 3, 4]);
  });
  it('returns null when nothing moves', () => {
    expect(reorder(5, [2], 2)).toBeNull();
    expect(reorder(5, [2], 3)).toBeNull();
    expect(reorder(5, [1, 2], 2)).toBeNull();
  });
});
