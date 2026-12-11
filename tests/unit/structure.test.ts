import { describe, expect, it } from 'vitest';
import { History } from '../../src/edit/history';
import { runStructural } from '../../src/edit/structure';
import type { Engine } from '../../src/engine/client';
import type { PageSizes } from '../../src/engine/protocol';

/** Engine stand-in: the "document" is a list of page sizes; snapshots copy it. */
function setup() {
  let pages: PageSizes = [[1, 1], [2, 2], [3, 3]];
  const snaps = new Map<number, PageSizes>();
  let n = 0;
  const calls: string[] = [];
  const engine = {
    async snapshot() {
      snaps.set(++n, pages.slice());
      calls.push(`snap ${n}`);
      return n;
    },
    async restore(id: number) {
      const s = snaps.get(id);
      if (!s) throw { code: 'invalid', message: 'snapshot expired' };
      pages = s.slice();
      calls.push(`restore ${id}`);
      return pages;
    },
    async dropSnapshot(id: number) {
      snaps.delete(id);
      calls.push(`drop ${id}`);
    },
    async pageSizes() {
      return pages;
    },
    async deletePages(p: number[]) {
      if (p.length >= pages.length) throw { code: 'invalid', message: 'A PDF needs at least one page' };
      pages = pages.filter((_, i) => !p.includes(i));
      return pages;
    },
  };
  const history = new History();
  history.onDrop((c) => c.dispose?.());
  const reloads: number[] = [];
  const host = {
    history,
    getEngine: async () => engine as unknown as Engine,
    reloadDoc: (sizes: PageSizes) => reloads.push(sizes.length),
  };
  return { engine, history, host, reloads, calls, snaps, count: () => pages.length };
}

describe('runStructural', () => {
  it('applies, undoes and redoes through snapshots, reloading each time', async () => {
    const s = setup();
    await runStructural(s.host, 'Delete page', async (e) => void (await e.deletePages([0])));
    expect(s.count()).toBe(2);
    expect(s.history.undoLabel()).toBe('Delete page');
    await s.history.undo();
    expect(s.count()).toBe(3);
    await s.history.redo();
    expect(s.count()).toBe(2);
    expect(s.reloads).toEqual([2, 3, 2]);
  });

  it('a failing op is not recorded, leaves the document as it was and frees its snapshot', async () => {
    const s = setup();
    await expect(runStructural(s.host, 'Delete pages', async (e) => void (await e.deletePages([0, 1, 2])))).rejects.toMatchObject({
      message: 'A PDF needs at least one page',
    });
    expect(s.history.canUndo()).toBe(false);
    expect(s.count()).toBe(3);
    expect(s.snaps.size).toBe(0);
  });

  it('dropped history entries free both snapshots', async () => {
    const s = setup();
    await runStructural(s.host, 'Delete page', async (e) => void (await e.deletePages([0])));
    await s.history.undo();
    expect(s.snaps.size).toBe(2);
    s.history.clear();
    expect(s.snaps.size).toBe(0);
  });

  it('takes the "after" snapshot only when undoing', async () => {
    const s = setup();
    await runStructural(s.host, 'Delete page', async (e) => void (await e.deletePages([0])));
    expect(s.snaps.size).toBe(1);
    await s.history.undo();
    expect(s.snaps.size).toBe(2);
    await s.history.redo();
    expect(s.count()).toBe(2);
  });

  it('an expired snapshot makes undo fail with expired (history drops it)', async () => {
    const s = setup();
    await runStructural(s.host, 'Delete page', async (e) => void (await e.deletePages([0])));
    s.snaps.clear();
    await expect(s.history.undo()).rejects.toMatchObject({ expired: true });
    expect(s.history.canUndo()).toBe(false);
  });

  it('runs UI effects after the document reloads on do, undo and redo', async () => {
    const s = setup();
    const log: string[] = [];
    s.host.reloadDoc = (sizes) => log.push(`reload ${sizes.length}`);
    await runStructural(s.host, 'Delete page', async (e) => void (await e.deletePages([0])), {
      effects: { done: () => log.push('done'), undone: () => log.push('undone') },
    });
    await s.history.undo();
    await s.history.redo();
    expect(log).toEqual(['reload 2', 'done', 'reload 3', 'undone', 'reload 2', 'done']);
  });
});
