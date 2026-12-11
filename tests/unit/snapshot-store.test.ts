import { describe, expect, it } from 'vitest';
import { SnapshotStore } from '../../src/engine/snapshot-store';

const b = (n: number) => new Uint8Array(n);

describe('SnapshotStore', () => {
  it('evicts the oldest beyond the count limit, never the one just added', () => {
    const s = new SnapshotStore({ count: 2, bytes: 1000 });
    expect(s.add(1, b(10))).toEqual([]);
    expect(s.add(2, b(10))).toEqual([]);
    expect(s.add(3, b(10))).toEqual([1]);
    expect(s.get(1)).toBeUndefined();
  });

  it('evicts by total bytes too, but keeps a single oversized snapshot', () => {
    const s = new SnapshotStore({ count: 10, bytes: 100 });
    s.add(1, b(40));
    s.add(2, b(40));
    expect(s.add(3, b(40))).toEqual([1]);
    expect(s.add(4, b(500))).toEqual([2, 3]);
    expect(s.get(4)?.length).toBe(500);
    expect(s.totalBytes).toBe(500);
  });

  it('get marks a snapshot recently used; delete frees it', () => {
    const s = new SnapshotStore({ count: 2, bytes: 1000 });
    s.add(1, b(1));
    s.add(2, b(1));
    s.get(1);
    expect(s.add(3, b(1))).toEqual([2]);
    s.delete(1);
    expect(s.totalBytes).toBe(1);
  });
});
