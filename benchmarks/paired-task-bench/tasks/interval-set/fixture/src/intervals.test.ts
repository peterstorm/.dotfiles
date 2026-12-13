import { expect, test } from 'bun:test';
import { intersect, normalize, union } from './intervals.ts';

test('normalize merges overlapping sorted intervals', () => {
  expect(normalize([[1, 4], [2, 6], [8, 9]])).toEqual([[1, 6], [8, 9]]);
});

test('union', () => {
  expect(union([[1, 2]], [[5, 6]])).toEqual([[1, 2], [5, 6]]);
});

test('intersect', () => {
  expect(intersect([[0, 10]], [[2, 4], [6, 12]])).toEqual([[2, 4], [6, 10]]);
});
