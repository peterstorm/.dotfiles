import { expect, test } from 'bun:test';
import { Emitter } from '../src/emitter.ts';

test('two once listeners both run on the first emit, never again', () => {
  const e = new Emitter();
  const seen: string[] = [];
  e.once('x', () => seen.push('a'));
  e.once('x', () => seen.push('b'));
  expect(e.emit('x')).toBe(2);
  expect(e.emit('x')).toBe(0);
  expect(seen).toEqual(['a', 'b']);
  expect(e.listenerCount('x')).toBe(0);
});

test('off of a later listener during emit skips it and nothing else', () => {
  const e = new Emitter();
  const seen: string[] = [];
  const c = () => seen.push('c');
  e.on('x', () => {
    seen.push('a');
    e.off('x', c);
  });
  e.on('x', () => seen.push('b'));
  e.on('x', c);
  e.on('x', () => seen.push('d'));
  expect(e.emit('x')).toBe(3);
  expect(seen).toEqual(['a', 'b', 'd']);
});

test('off of the running listener does not skip the next', () => {
  const e = new Emitter();
  const seen: string[] = [];
  const a = () => {
    seen.push('a');
    e.off('x', a);
  };
  e.on('x', a);
  e.on('x', () => seen.push('b'));
  e.emit('x');
  e.emit('x');
  expect(seen).toEqual(['a', 'b', 'b']);
});

test('off of an earlier listener during emit does not skip the next', () => {
  const e = new Emitter();
  const seen: string[] = [];
  const a = () => seen.push('a');
  e.on('x', a);
  e.on('x', () => {
    seen.push('b');
    e.off('x', a);
  });
  e.on('x', () => seen.push('c'));
  expect(e.emit('x')).toBe(3);
  expect(seen).toEqual(['a', 'b', 'c']);
});

test('listeners added during emit run from the next emit', () => {
  const e = new Emitter();
  const seen: string[] = [];
  e.once('x', () => {
    seen.push('a');
    e.on('x', () => seen.push('late'));
  });
  expect(e.emit('x')).toBe(1);
  expect(e.emit('x')).toBe(1);
  expect(seen).toEqual(['a', 'late']);
});

test('a once listener re-emitting runs once', () => {
  const e = new Emitter();
  let runs = 0;
  e.once('x', () => {
    runs++;
    e.emit('x');
  });
  e.emit('x');
  expect(runs).toBe(1);
});

test('duplicate registrations and off removes the earliest', () => {
  const e = new Emitter();
  const seen: string[] = [];
  const fn = () => seen.push('fn');
  e.once('x', fn);
  e.on('x', fn);
  expect(e.listenerCount('x')).toBe(2);
  e.off('x', fn);
  expect(e.listenerCount('x')).toBe(1);
  e.emit('x');
  e.emit('x');
  expect(seen).toEqual(['fn', 'fn']);
});

test('events are independent', () => {
  const e = new Emitter();
  const seen: string[] = [];
  e.once('x', () => seen.push('x'));
  e.on('y', () => seen.push('y'));
  e.emit('y');
  e.emit('x');
  e.emit('y');
  expect(seen).toEqual(['y', 'x', 'y']);
  expect(e.listenerCount('x')).toBe(0);
  expect(e.listenerCount('y')).toBe(1);
});
