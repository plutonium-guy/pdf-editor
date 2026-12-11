import { describe, test, expect, vi } from 'vitest';
import { RenderScheduler } from '../../src/engine/scheduler';

/** Fake bitmap with a spy on close(). */
function bmp(tag: string) {
  return { tag, close: vi.fn() } as unknown as ImageBitmap & { tag: string; close: ReturnType<typeof vi.fn> };
}

/** A render fn whose calls resolve only when the test says so. */
function controllableRender() {
  const calls: { index: number; scale: number; resolve: (b: ImageBitmap) => void }[] = [];
  const render = (index: number, scale: number) =>
    new Promise<ImageBitmap>((resolve) => calls.push({ index, scale, resolve }));
  return { calls, render };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('RenderScheduler', () => {
  test('resolves with the rendered bitmap', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    const p = s.request(0, 1, 0);
    await tick();
    const b = bmp('a');
    calls[0].resolve(b);
    expect(await p).toBe(b);
  });

  test('superseded request resolves null', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    const blocker = s.request(9, 1, 0); // occupies the single slot
    const first = s.request(0, 1, 1);
    const second = s.request(0, 2, 1);
    expect(await first).toBeNull();
    await tick();
    calls[0].resolve(bmp('blocker'));
    await blocker;
    await tick();
    expect(calls[1]).toMatchObject({ index: 0, scale: 2 });
    const b = bmp('second');
    calls[1].resolve(b);
    expect(await second).toBe(b);
    expect(calls).toHaveLength(2);
  });

  test('cancelAllExcept drops queued work', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    const ps = Array.from({ length: 10 }, (_, i) => s.request(i, 1, i));
    await tick();
    s.cancelAllExcept(new Set([0, 3]));
    calls[0].resolve(bmp('0'));
    await tick();
    await tick();
    expect(calls.map((c) => c.index)).toEqual([0, 3]);
    calls[1].resolve(bmp('3'));
    const results = await Promise.all(ps);
    expect(results.map((r) => (r ? (r as unknown as { tag: string }).tag : null))).toEqual(
      ['0', null, null, '3', null, null, null, null, null, null],
    );
  });

  test('runs lower priority number first', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    s.request(5, 1, 0);
    s.request(1, 1, 7);
    s.request(2, 1, 2);
    s.request(3, 1, 5);
    await tick();
    for (let i = 0; i < 4; i++) {
      calls[i].resolve(bmp(String(i)));
      await tick();
      await tick();
    }
    expect(calls.map((c) => c.index)).toEqual([5, 2, 3, 1]);
  });

  test('scheduler drops stale renders', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    const old = s.request(0, 1, 0);
    await tick();
    const fresh = s.request(0, 2, 0); // supersedes the in-flight render
    const stale = bmp('stale');
    calls[0].resolve(stale);
    expect(await old).toBeNull();
    expect(stale.close).toHaveBeenCalled();
    await tick();
    calls[1].resolve(bmp('fresh'));
    expect(await fresh).not.toBeNull();
  });

  test('cancelled in-flight render is closed and resolves null', async () => {
    const { calls, render } = controllableRender();
    const s = new RenderScheduler(render);
    const p = s.request(4, 1, 0);
    await tick();
    s.cancelAllExcept(new Set());
    const b = bmp('x');
    calls[0].resolve(b);
    expect(await p).toBeNull();
    expect(b.close).toHaveBeenCalled();
  });

  test('concurrency 1 never overlaps', async () => {
    let active = 0;
    let max = 0;
    const s = new RenderScheduler(async () => {
      active++;
      max = Math.max(max, active);
      await tick();
      active--;
      return bmp('b');
    });
    await Promise.all([0, 1, 2, 3, 4].map((i) => s.request(i, 1, i)));
    expect(max).toBe(1);
  });

  test('render failure resolves null and the queue keeps going', async () => {
    let n = 0;
    const s = new RenderScheduler(async () => {
      if (n++ === 0) throw new Error('boom');
      return bmp('ok');
    });
    const [a, b] = await Promise.all([s.request(0, 1, 0), s.request(1, 1, 1)]);
    expect(a).toBeNull();
    expect(b).not.toBeNull();
  });
});
