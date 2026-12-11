import { describe, expect, it } from 'vitest';
import { History, type Command } from '../../src/edit/history';

function cmd(log: string[], name: string, ids?: string[], delay = 0): Command {
  const wait = () => new Promise((r) => setTimeout(r, delay));
  return {
    label: name,
    ids,
    async do() {
      await wait();
      log.push(`do ${name}`);
    },
    async undo() {
      await wait();
      log.push(`undo ${name}`);
    },
  };
}

describe('History', () => {
  it('push runs do and enables undo', async () => {
    const log: string[] = [];
    const h = new History();
    expect(h.canUndo()).toBe(false);
    await h.push(cmd(log, 'a'));
    expect(log).toEqual(['do a']);
    expect(h.canUndo()).toBe(true);
    expect(h.undoLabel()).toBe('a');
    expect(h.canRedo()).toBe(false);
  });

  it('undo then redo replays', async () => {
    const log: string[] = [];
    const h = new History();
    await h.push(cmd(log, 'a'));
    expect(await h.undo()).toBe(true);
    expect(h.redoLabel()).toBe('a');
    expect(await h.redo()).toBe(true);
    expect(log).toEqual(['do a', 'undo a', 'do a']);
    expect(await h.redo()).toBe(false);
  });

  it('push after undo clears redo', async () => {
    const log: string[] = [];
    const h = new History();
    await h.push(cmd(log, 'a'));
    await h.undo();
    await h.push(cmd(log, 'b'));
    expect(h.canRedo()).toBe(false);
    expect(h.undoLabel()).toBe('b');
  });

  it('limit drops oldest', async () => {
    const log: string[] = [];
    const h = new History({ limit: 2 });
    for (const n of ['a', 'b', 'c']) await h.push(cmd(log, n));
    expect(await h.undo()).toBe(true);
    expect(await h.undo()).toBe(true);
    expect(await h.undo()).toBe(false);
    expect(log.slice(3)).toEqual(['undo c', 'undo b']);
  });

  it('dirty tracks position', async () => {
    const h = new History();
    expect(h.dirty).toBe(false);
    await h.push(cmd([], 'a'));
    expect(h.dirty).toBe(true);
    h.markClean();
    expect(h.dirty).toBe(false);
    await h.undo();
    expect(h.dirty).toBe(true);
    await h.redo();
    expect(h.dirty).toBe(false);
  });

  it('dirty stays true when the clean point was dropped by the limit', async () => {
    const h = new History({ limit: 1 });
    await h.push(cmd([], 'a'));
    h.markClean();
    await h.undo();
    await h.push(cmd([], 'b'));
    expect(h.dirty).toBe(true);
    await h.undo();
    expect(h.dirty).toBe(true); // the clean point (after a) is gone from history
  });

  it('history drops entries for purged ids', async () => {
    const log: string[] = [];
    const h = new History();
    await h.push(cmd(log, 'one'));
    await h.push(cmd(log, 'two', ['a2']));
    await h.push(cmd(log, 'three'));
    h.dropIds(['a2']);
    await h.undo();
    await h.undo();
    expect(await h.undo()).toBe(false);
    expect(log.slice(3)).toEqual(['undo three', 'undo one']);
  });

  it('concurrent push calls run in order', async () => {
    const log: string[] = [];
    const h = new History();
    await Promise.all([h.push(cmd(log, 'slow', undefined, 30)), h.push(cmd(log, 'fast')), h.undo()]);
    expect(log).toEqual(['do slow', 'do fast', 'undo fast']);
    expect(h.undoLabel()).toBe('slow');
  });

  it('a failing command is not recorded and does not block the queue', async () => {
    const log: string[] = [];
    const h = new History();
    const bad: Command = { label: 'bad', do: () => Promise.reject(new Error('nope')), undo: async () => {} };
    await expect(h.push(bad)).rejects.toThrow('nope');
    expect(h.canUndo()).toBe(false);
    await h.push(cmd(log, 'ok'));
    expect(h.undoLabel()).toBe('ok');
  });

  it('onChange fires and clear resets', async () => {
    const h = new History();
    let n = 0;
    h.onChange(() => n++);
    await h.push(cmd([], 'a'));
    h.clear();
    expect(n).toBe(2);
    expect(h.canUndo()).toBe(false);
    expect(h.dirty).toBe(false);
  });

  it('run executes after queued commands without recording history', async () => {
    const log: string[] = [];
    const h = new History();
    const p = h.push(cmd(log, 'slow', undefined, 20));
    const r = h.run(async () => {
      log.push('save');
      return 7;
    });
    expect(await r).toBe(7);
    await p;
    expect(log).toEqual(['do slow', 'save']);
    expect(h.undoLabel()).toBe('slow');
  });

  it('onDrop fires for evicted and discarded entries', async () => {
    const dropped: string[] = [];
    const h = new History({ limit: 2 });
    h.onDrop((c) => dropped.push(c.label));
    for (const n of ['a', 'b', 'c']) await h.push(cmd([], n));
    expect(dropped).toEqual(['a']); // evicted by the limit
    await h.undo();
    await h.push(cmd([], 'd'));
    expect(dropped).toEqual(['a', 'c']); // redo branch discarded
    await h.push(cmd([], 'e', ['x1']));
    h.dropIds(['x1']);
    expect(dropped).toEqual(['a', 'c', 'b', 'e']); // b evicted by e, then e dropped by id
    h.clear();
    expect(dropped).toEqual(['a', 'c', 'b', 'e', 'd']);
  });

  it('an expired undo drops that entry and everything older', async () => {
    const log: string[] = [];
    const dropped: string[] = [];
    const h = new History();
    h.onDrop((c) => dropped.push(c.label));
    await h.push(cmd(log, 'old'));
    const stale: Command = { label: 'stale', do: async () => {}, undo: () => Promise.reject({ expired: true, message: 'gone' }) };
    await h.push(stale);
    await h.push(cmd(log, 'new'));
    await h.undo();
    await expect(h.undo()).rejects.toMatchObject({ expired: true });
    expect(h.canUndo()).toBe(false);
    expect(h.canRedo()).toBe(true);
    expect(dropped).toEqual(['old', 'stale']);
    expect(h.dirty).toBe(true);
  });
});
