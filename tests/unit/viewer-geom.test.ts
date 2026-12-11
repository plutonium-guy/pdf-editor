import { describe, expect, it } from 'vitest';
import { clientToDisplay, displayToClient, type PageFrame } from '../../src/ui/view-geom';

const frame = (rotation: number): PageFrame => ({ center: [500, 400], size: [200, 100], scale: 2, rotation });

describe('view geometry', () => {
  it('maps the page centre to the slot centre', () => {
    for (const r of [0, 90, 180, 270]) expect(displayToClient(frame(r), [100, 50])).toEqual([500, 400]);
  });

  it('unrotated: top-left corner is up-left of centre', () => {
    expect(displayToClient(frame(0), [0, 0])).toEqual([300, 300]);
  });

  it('rotated 90°: top-left corner of the page appears top-right', () => {
    const [x, y] = displayToClient(frame(90), [0, 0]);
    expect([Math.round(x), Math.round(y)]).toEqual([600, 200]);
  });

  it('clientToDisplay inverts displayToClient for every rotation', () => {
    for (const r of [0, 90, 180, 270]) {
      for (const p of [[0, 0], [200, 100], [37.5, 81.25]] as [number, number][]) {
        const c = displayToClient(frame(r), p);
        const back = clientToDisplay(frame(r), c[0], c[1]);
        expect(back[0]).toBeCloseTo(p[0], 6);
        expect(back[1]).toBeCloseTo(p[1], 6);
      }
    }
  });
});
