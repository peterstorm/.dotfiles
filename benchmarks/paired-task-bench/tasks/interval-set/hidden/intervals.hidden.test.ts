import { describe, expect, test } from 'bun:test';
import * as m from '../src/intervals.ts';
import { type Interval, intersect, normalize, union } from '../src/intervals.ts';

const subtract = (m as Record<string, unknown>).subtract as (a: readonly Interval[], b: readonly Interval[]) => Interval[];
const totalLength = (m as Record<string, unknown>).totalLength as (a: readonly Interval[]) => number;

// A reference over small integer ranges: the set of covered integers.
const cover = (xs: readonly Interval[]) => {
  const s = new Set<number>();
  for (const [a, b] of xs) for (let i = a; i < b; i++) s.add(i);
  return s;
};
const toIntervals = (s: Set<number>): Interval[] => {
  const sorted = [...s].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === n) last[1] = n + 1;
    else out.push([n, n + 1]);
  }
  return out;
};
let seed = 20261213;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed % n;
};
const randomList = (): Interval[] =>
  Array.from({ length: rand(6) }, () => {
    const s = rand(30) - 5;
    return [s, s + rand(10) - 2] as Interval;
  });

describe('normalize', () => {
  test('unsorted', () => expect(normalize([[8, 9], [1, 4], [2, 6]])).toEqual([[1, 6], [8, 9]]));
  test('nested', () => expect(normalize([[1, 10], [2, 3]])).toEqual([[1, 10]]));
  test('touching merges', () => expect(normalize([[3, 5], [1, 3]])).toEqual([[1, 5]]));
  test('drops empty', () => expect(normalize([[4, 4], [5, 2], [1, 2]])).toEqual([[1, 2]]));
  test('empty list', () => expect(normalize([])).toEqual([]));
  test('does not mutate', () => {
    const input: Interval[] = [[5, 6], [1, 2]];
    const copy = JSON.stringify(input);
    normalize(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
  test('matches the reference on random lists', () => {
    for (let k = 0; k < 300; k++) {
      const xs = randomList();
      expect(normalize(xs)).toEqual(toIntervals(cover(xs)));
    }
  });
});

describe('subtract', () => {
  test('is exported', () => expect(typeof subtract).toBe('function'));
  test('punches holes', () => expect(subtract([[0, 10]], [[2, 3], [5, 7]])).toEqual([[0, 2], [3, 5], [7, 10]]));
  test('removes everything', () => expect(subtract([[1, 3]], [[0, 5]])).toEqual([]));
  test('nothing to remove', () => expect(subtract([[3, 1], [1, 3]], [])).toEqual([[1, 3]]));
  test('unsorted, overlapping inputs', () =>
    expect(subtract([[5, 9], [0, 4], [3, 6]], [[8, 12], [2, 3], [1, 2]])).toEqual([[0, 1], [3, 8]]));
  test('matches the reference on random lists', () => {
    for (let k = 0; k < 300; k++) {
      const a = randomList();
      const b = randomList();
      const expected = new Set([...cover(a)].filter((n) => !cover(b).has(n)));
      expect(subtract(a, b)).toEqual(toIntervals(expected));
    }
  });
});

describe('totalLength', () => {
  test('is exported', () => expect(typeof totalLength).toBe('function'));
  test('counts overlaps once', () => expect(totalLength([[0, 5], [3, 8], [10, 11]])).toBe(9));
  test('random', () => {
    for (let k = 0; k < 200; k++) {
      const xs = randomList();
      expect(totalLength(xs)).toBe(cover(xs).size);
    }
  });
});

describe('union and intersect still work', () => {
  test('random', () => {
    for (let k = 0; k < 300; k++) {
      const a = randomList();
      const b = randomList();
      expect(union(a, b)).toEqual(toIntervals(new Set([...cover(a), ...cover(b)])));
      expect(intersect(a, b)).toEqual(toIntervals(new Set([...cover(a)].filter((n) => cover(b).has(n)))));
    }
  });
});
