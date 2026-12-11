/**
 * Undo snapshot bytes kept by the worker, least recently used first. Bounded by count and by
 * total bytes (a 200 MB document must not pile up gigabytes); the newest is never evicted.
 */
export class SnapshotStore {
  private items = new Map<number, Uint8Array>();
  totalBytes = 0;

  constructor(private limits: { count: number; bytes: number }) {}

  /** Adds a snapshot; returns the ids evicted to stay within the limits. */
  add(id: number, bytes: Uint8Array): number[] {
    this.items.set(id, bytes);
    this.totalBytes += bytes.length;
    const evicted: number[] = [];
    for (const old of this.items.keys()) {
      if (old === id) break;
      if (this.items.size <= this.limits.count && this.totalBytes <= this.limits.bytes) break;
      this.delete(old);
      evicted.push(old);
    }
    return evicted;
  }

  /** The bytes, marking the snapshot most recently used. */
  get(id: number): Uint8Array | undefined {
    const b = this.items.get(id);
    if (b) {
      this.items.delete(id);
      this.items.set(id, b);
    }
    return b;
  }

  delete(id: number): void {
    const b = this.items.get(id);
    if (!b) return;
    this.items.delete(id);
    this.totalBytes -= b.length;
  }
}
