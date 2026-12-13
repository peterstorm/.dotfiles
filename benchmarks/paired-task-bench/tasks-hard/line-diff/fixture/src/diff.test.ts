import { expect, test } from 'bun:test';
import { applyPatch, diff } from './index.ts';

const lines = (s: string) => s.split(' ');

test('equal inputs give an empty patch', () => {
  expect(diff(lines('a b c'), lines('a b c'))).toBe('');
});

test('round trip', () => {
  const a = lines('a b c d e f g h i j k l m n o p');
  const b = lines('a b X d e f g h i j k l m n Y p');
  expect(applyPatch(a, diff(a, b))).toEqual(b);
});
