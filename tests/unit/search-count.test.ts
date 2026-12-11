import { test, expect } from 'vitest';
import { formatCount } from '../../src/ui/search';

test('formats counts', () => {
  expect(formatCount('', -1, 0, false)).toBe('');
  expect(formatCount('ab', -1, 0, false)).toBe('No results');
  expect(formatCount('ab', 0, 3, false)).toBe('1 of 3');
  expect(formatCount('ab', 4, 1000, true)).toBe('5 of 1000+');
});
