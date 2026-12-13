import { expect, test } from 'bun:test';
import { parseCsv } from './csv.ts';

test('simple records', () => {
  expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
    ['a', 'b', 'c'],
    ['1', '2', '3'],
  ]);
});

test('empty input', () => {
  expect(parseCsv('')).toEqual([]);
});

test('no trailing newline', () => {
  expect(parseCsv('x,y')).toEqual([['x', 'y']]);
});
