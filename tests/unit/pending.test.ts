import { test, expect } from 'vitest';
import { PendingRenders } from '../../src/ui/viewer';

test('finishing an old request does not clear a newer one', () => {
  const p = new PendingRenders();
  const t1 = p.begin(0);
  p.drop(0); // page scrolled away, request cancelled
  const t2 = p.begin(0); // scrolled back: new request
  p.finish(0, t1); // the cancelled render settles late
  expect(p.has(0)).toBe(true);
  p.finish(0, t2);
  expect(p.has(0)).toBe(false);
});
