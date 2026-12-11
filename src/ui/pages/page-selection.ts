/** Selected pages in the Pages grid (pure state, no DOM). */
export class PageSelection {
  selected = new Set<number>();
  anchor: number | null = null;

  /** Plain click selects one; shift selects anchor..i; meta (⌘ / Ctrl) toggles i. */
  click(i: number, mods: { shift: boolean; meta: boolean }): void {
    if (mods.shift && this.anchor !== null) {
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      this.selected = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k));
      return;
    }
    if (mods.meta) {
      if (this.selected.has(i)) this.selected.delete(i);
      else this.selected.add(i);
    } else {
      this.selected = new Set([i]);
    }
    this.anchor = i;
  }

  all(n: number): void {
    this.selected = new Set(Array.from({ length: n }, (_, k) => k));
    if (this.anchor === null && n) this.anchor = 0;
  }

  clear(): void {
    this.selected.clear();
    this.anchor = null;
  }

  /** Drops pages that no longer exist (after the page count shrank). */
  clamp(n: number): void {
    for (const i of [...this.selected]) if (i >= n) this.selected.delete(i);
    if (this.anchor !== null && this.anchor >= n) this.anchor = null;
  }

  sorted(): number[] {
    return [...this.selected].sort((a, b) => a - b);
  }
}

/**
 * New page order after moving `pages` (kept in ascending order) into the gap before page `to`
 * (`to` = count: the end). Null when the order would not change.
 */
export function reorder(count: number, pages: number[], to: number): number[] | null {
  const moving = [...new Set(pages)].sort((a, b) => a - b);
  const set = new Set(moving);
  const rest = Array.from({ length: count }, (_, k) => k).filter((k) => !set.has(k));
  const at = rest.filter((k) => k < to).length;
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  return order.every((p, i) => p === i) ? null : order;
}
