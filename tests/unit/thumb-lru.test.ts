import { describe, expect, it } from 'vitest';
import { ThumbLru } from '../../src/ui/thumbnails';

describe('ThumbLru', () => {
  it('evicts least recently shown, never a thumbnail on screen', () => {
    const l = new ThumbLru(2);
    l.rendered(0);
    l.rendered(1);
    l.setVisible(0, true);
    l.setVisible(1, true);
    l.setVisible(2, true);
    expect(l.rendered(2)).toEqual([]); // everything else is on screen: over budget is fine
    l.setVisible(0, false);
    expect(l.rendered(3)).toEqual([0]);
    l.setVisible(1, false);
    l.setVisible(2, false);
    expect(l.rendered(4)).toEqual([1, 2]);
  });

  it('showing again refreshes recency', () => {
    const l = new ThumbLru(2);
    l.rendered(0);
    l.rendered(1);
    l.touch(0);
    expect(l.rendered(2)).toEqual([1]);
    expect(l.has(0)).toBe(true);
  });
});
