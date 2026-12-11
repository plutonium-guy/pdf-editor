import { describe, expect, it } from 'vitest';
import { RedactionMarks } from '../../src/edit/redactions';
import { History } from '../../src/edit/history';

function setup() {
  const history = new History();
  const marks = new RedactionMarks(history);
  let changes = 0;
  marks.onChange(() => changes++);
  return { history, marks, changes: () => changes };
}

describe('RedactionMarks', () => {
  it('add, remove and undo', async () => {
    const { history, marks, changes } = setup();
    const a = await marks.add(0, [[10, 10, 50, 20]], 'area');
    const b = await marks.add(2, [[1, 1, 5, 5], [1, 10, 5, 5]], 'text');
    expect(marks.list().map((m) => [m.id, m.page, m.source])).toEqual([[a, 0, 'area'], [b, 2, 'text']]);
    await marks.remove(a);
    expect(marks.list().map((m) => m.id)).toEqual([b]);
    await history.undo();
    expect(marks.list().map((m) => m.id)).toEqual([a, b]);
    await history.undo();
    expect(marks.list().map((m) => m.id)).toEqual([a]);
    await history.redo();
    expect(marks.list().map((m) => m.id)).toEqual([a, b]);
    expect(history.undoLabel()).toBe('Mark for redaction');
    expect(changes()).toBe(6);
  });

  it('byPage merges every mark on a page into one rect list', async () => {
    const { marks } = setup();
    await marks.add(1, [[0, 0, 1, 1]], 'area');
    await marks.add(0, [[5, 5, 1, 1]], 'search');
    await marks.add(1, [[2, 2, 1, 1], [3, 3, 1, 1]], 'text');
    const by = marks.byPage();
    expect([...by.keys()].sort()).toEqual([0, 1]);
    expect(by.get(1)).toEqual([[0, 0, 1, 1], [2, 2, 1, 1], [3, 3, 1, 1]]);
    expect(marks.count).toBe(3);
  });

  it('add many at once is one undo step; clear is undoable', async () => {
    const { history, marks } = setup();
    await marks.addMany([{ page: 0, rects: [[0, 0, 1, 1]] }, { page: 1, rects: [[0, 0, 1, 1]] }], 'search');
    expect(marks.count).toBe(2);
    await marks.clear();
    expect(marks.count).toBe(0);
    await history.undo();
    expect(marks.count).toBe(2);
    await history.undo();
    expect(marks.count).toBe(0);
  });

  it('replaceAll restores a saved list without touching history', async () => {
    const { history, marks } = setup();
    await marks.add(0, [[0, 0, 1, 1]], 'area');
    const saved = marks.list();
    marks.replaceAll([]);
    expect(marks.count).toBe(0);
    marks.replaceAll(saved);
    expect(marks.list()).toEqual(saved);
    expect(history.undoLabel()).toBe('Mark for redaction');
  });
});
