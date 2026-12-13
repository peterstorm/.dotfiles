import { expect, test } from 'bun:test';
import { Emitter } from './emitter.ts';

test('calls listeners in order with arguments', () => {
  const e = new Emitter();
  const seen: unknown[] = [];
  e.on('x', (a) => seen.push(['first', a]));
  e.on('x', (a) => seen.push(['second', a]));
  expect(e.emit('x', 1)).toBe(2);
  expect(seen).toEqual([['first', 1], ['second', 1]]);
});

test('off removes a listener', () => {
  const e = new Emitter();
  const fn = () => {};
  e.on('x', fn);
  e.off('x', fn);
  expect(e.listenerCount('x')).toBe(0);
  expect(e.emit('x')).toBe(0);
});
