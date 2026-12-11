import { test, expect, vi } from 'vitest';
import { Engine } from '../../src/engine/client';

class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  terminate() {}
}

test('worker error rejects pending calls and reports a crash', async () => {
  const w = new FakeWorker();
  const engine = Engine.fromWorker(w as unknown as Worker);
  const onCrash = vi.fn();
  engine.onCrash(onCrash);
  const p = engine.save();
  w.dispatchEvent(Object.assign(new Event('error'), { message: 'boom' }));
  await expect(p).rejects.toMatchObject({ code: 'engine_crashed' });
  expect(onCrash).toHaveBeenCalled();
  await expect(engine.save()).rejects.toMatchObject({ code: 'engine_crashed' });
});

test('fatal reply from the worker is treated as a crash', async () => {
  const w = new FakeWorker();
  const engine = Engine.fromWorker(w as unknown as Worker);
  const onCrash = vi.fn();
  engine.onCrash(onCrash);
  const p = engine.save();
  const id = (w.posted[0] as { id: number }).id;
  w.dispatchEvent(new MessageEvent('message', { data: { id, ok: false, fatal: true, error: { code: 'pdfium', message: 'RuntimeError: Aborted()' } } }));
  await expect(p).rejects.toMatchObject({ code: 'engine_crashed' });
  expect(onCrash).toHaveBeenCalled();
});
