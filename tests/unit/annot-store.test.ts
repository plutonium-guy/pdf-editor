import { describe, expect, it } from 'vitest';
import { AnnotStore } from '../../src/edit/annotations';
import { History } from '../../src/edit/history';
import type { Engine } from '../../src/engine/client';
import type { AnnotData, AnnotInfo, Rect } from '../../src/engine/protocol';

/** In-memory stand-in for the engine's annotation ops. */
function fakeEngine() {
  const items = new Map<string, AnnotInfo & { hidden?: boolean }>();
  let n = 0;
  const calls: string[] = [];
  const e = {
    calls,
    async annotList(page: number) {
      return [...items.values()].filter((a) => a.page === page && !a.hidden).map((a) => ({ ...a }));
    },
    async annotCreate(page: number, data: AnnotData, id?: string) {
      calls.push(`create ${id ?? ''} ${data.image ? 'img' : ''}`.trim());
      const nid = id ?? `a${++n}`;
      const { image: _image, ...rest } = data;
      items.set(nid, { id: nid, page, kind: data.kind, rect: data.rect!, own: true, data: rest, contents: null, author: 'PDF Editor' });
      return nid;
    },
    async annotUpdate(id: string, data: AnnotData) {
      calls.push(`update ${id} ${data.color}`);
      items.get(id)!.data = data;
    },
    async annotDelete(id: string) {
      calls.push(`delete ${id}`);
      const a = items.get(id)!;
      if (a.own) items.delete(id);
      else a.hidden = true;
    },
    async annotRestore(id: string) {
      calls.push(`restore ${id}`);
      items.get(id)!.hidden = false;
    },
    async annotMove(id: string, rect: Rect) {
      calls.push(`move ${id} ${rect.join(',')}`);
      items.get(id)!.rect = rect;
    },
    async annotSetContents(id: string, text: string) {
      calls.push(`contents ${id} ${text}`);
      items.get(id)!.contents = text;
    },
    async annotListAll() {
      calls.push('listAll');
      return [...items.values()].filter((a) => !a.hidden).map((a) => ({ ...a }));
    },
    addForeign(id: string, page: number) {
      items.set(id, { id, page, kind: 'rect', rect: [0, 0, 10, 10], own: false, data: null, contents: 'x', author: 'Alice' });
    },
  };
  return e;
}

const rect = (r: Rect, color = '#e5484d'): AnnotData => ({ kind: 'rect', rect: r, rects: [], paths: [], color, opacity: 1, width: 2, fill: null, text: null, fontSize: null });

function setup() {
  const engine = fakeEngine();
  const history = new History();
  const changed: number[][] = [];
  const store = new AnnotStore(engine as unknown as Engine, history, (p) => changed.push(p));
  return { engine, history, store, changed };
}

describe('AnnotStore', () => {
  it('create lists, notifies, and undo/redo keeps the same id', async () => {
    const { store, history, changed, engine } = setup();
    const id = await store.create(0, rect([1, 2, 3, 4]));
    expect((await store.list(0)).map((a) => a.id)).toEqual([id]);
    expect(changed).toEqual([[0]]);
    await history.undo();
    expect(await store.list(0)).toEqual([]);
    await history.redo();
    expect((await store.list(0)).map((a) => a.id)).toEqual([id]);
    expect(engine.calls).toEqual(['create', `delete ${id}`, `create ${id}`]);
  });

  it('undo of deleting an own image recreates it with its pixels', async () => {
    const { store, history, engine } = setup();
    const img: AnnotData = { ...rect([0, 0, 5, 5]), kind: 'image', image: { width: 1, height: 1, rgba: new Uint8Array(4) } };
    const id = await store.create(0, img);
    await store.list(0);
    await store.remove(id);
    await history.undo();
    expect(engine.calls.at(-1)).toBe(`create ${id} img`);
  });

  it('deleting a foreign annotation hides it; undo restores', async () => {
    const { store, history, engine } = setup();
    engine.addForeign('f1', 1);
    await store.list(1);
    await store.remove('f1');
    expect(await store.list(1)).toEqual([]);
    await history.undo();
    expect((await store.list(1)).map((a) => a.id)).toEqual(['f1']);
    expect(engine.calls).toEqual(['delete f1', 'restore f1']);
  });

  it('update and move undo to the previous state', async () => {
    const { store, history, engine } = setup();
    const id = await store.create(0, rect([1, 1, 10, 10]));
    await store.list(0);
    await store.update(id, rect([1, 1, 10, 10], '#3d63ff'));
    await store.move(id, [50, 50, 10, 10]);
    await history.undo();
    await history.undo();
    // own annotations: undoing a move restores the exact previous data
    expect(engine.calls.slice(1)).toEqual([`update ${id} #3d63ff`, `move ${id} 50,50,10,10`, `update ${id} #3d63ff`, `update ${id} #e5484d`]);
    expect(history.undoLabel()).toBe('Add rectangle');
  });

  it('setContents undo restores the old comment', async () => {
    const { store, history, engine } = setup();
    engine.addForeign('f1', 0);
    await store.list(0);
    await store.setContents('f1', 'new');
    expect(store.find('f1')?.contents).toBe('new');
    await history.undo();
    expect((await store.list(0))[0].contents).toBe('x');
  });

  it('find and pageOf use the cache', async () => {
    const { store, engine } = setup();
    engine.addForeign('f1', 2);
    expect(store.find('f1')).toBeUndefined();
    await store.list(2);
    expect(store.pageOf('f1')).toBe(2);
  });

  it('undo of deleting an own annotation restores its comment', async () => {
    const { store, history, engine } = setup();
    const id = await store.create(0, rect([1, 1, 10, 10]));
    await store.list(0);
    await store.setContents(id, 'Fix this');
    await store.remove(id);
    await history.undo();
    expect(engine.calls.slice(-2)).toEqual([`create ${id}`, `contents ${id} Fix this`]);
    expect(store.find(id)?.contents).toBe('Fix this');
  });

  it('listAll is one batched engine call and fills the cache', async () => {
    const { store, engine } = setup();
    engine.addForeign('f1', 0);
    engine.addForeign('f2', 2);
    const all = await store.listAll(3);
    expect(all.map((a) => a.id)).toEqual(['f1', 'f2']);
    expect(engine.calls).toEqual(['listAll']);
    expect(store.pageOf('f2')).toBe(2);
    await store.list(1);
    expect(engine.calls).toEqual(['listAll']);
  });

  it('patch merges into the data current when it runs (quick successive changes keep both)', async () => {
    const { store, history } = setup();
    const id = await store.create(0, rect([1, 1, 10, 10]));
    await store.list(0);
    const a = store.patch(id, { color: '#3d63ff' });
    const b = store.patch(id, { width: 8 });
    await Promise.all([a, b]);
    const d = store.find(id)!.data!;
    expect([d.color, d.width]).toEqual(['#3d63ff', 8]);
    await history.undo();
    expect(store.find(id)!.data!.width).toBe(2);
    expect(store.find(id)!.data!.color).toBe('#3d63ff');
  });
});
