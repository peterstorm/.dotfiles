import { describe, expect, test } from 'bun:test';
import { get, type Json, PointerError, set } from '../src/pointer.ts';

// RFC 6901 section 5.
const rfc: Json = { foo: ['bar', 'baz'], '': 0, 'a/b': 1, 'c%d': 2, 'e^f': 3, 'g|h': 4, 'i\\j': 5, 'k"l': 6, ' ': 7, 'm~n': 8 };

const kindOf = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(PointerError);
    return (e as PointerError).kind;
  }
  return 'no error';
};

describe('get', () => {
  test.each([
    ['', rfc], ['/foo', ['bar', 'baz']], ['/foo/0', 'bar'], ['/', 0], ['/a~1b', 1], ['/c%d', 2], ['/e^f', 3], ['/g|h', 4],
    ['/i\\j', 5], ['/k"l', 6], ['/ ', 7], ['/m~0n', 8],
  ] as Array<[string, Json]>)('%p', (p, v) => expect(get(rfc, p)).toEqual(v));
  test('~01 is ~1', () => expect(get({ '~1': 'x', '/': 'y' }, '/~01')).toBe('x'));
  test('not found', () => {
    for (const p of ['/nope', '/foo/2', '/foo/-', '/foo/01', '/foo/-1', '/foo/0/x', '/foo/1.0', '/toString', '/__proto__']) {
      expect(get(rfc, p)).toBeUndefined();
    }
  });
  test('null values are values', () => expect(get({ a: null }, '/a')).toBeNull());
  test('malformed', () => {
    for (const p of ['foo', '/~2', '/a~', '/~a']) expect(kindOf(() => get(rfc, p))).toBe('malformed');
  });
});

describe('set', () => {
  const doc: Json = { a: { b: [1, 2, { c: 'd' }] }, keep: { deep: [1] } };
  const frozen = JSON.stringify(doc);
  test('replaces deep and shares untouched subtrees', () => {
    const out = set(doc, '/a/b/2/c', 'e') as { a: { b: Json[] }; keep: Json };
    expect(out).toEqual({ a: { b: [1, 2, { c: 'e' }] }, keep: { deep: [1] } });
    expect(JSON.stringify(doc)).toBe(frozen);
    expect(out.keep).toBe((doc as { keep: Json }).keep);
    expect(out.a.b[0]).toBe(1);
    expect(out).not.toBe(doc);
  });
  test('adds a property', () => expect(set({ a: 1 }, '/b', 2)).toEqual({ a: 1, b: 2 }));
  test('appends with -', () => expect(set({ x: [1] }, '/x/-', 2)).toEqual({ x: [1, 2] }));
  test('replaces an index', () => expect(set([1, 2, 3], '/1', 'two')).toEqual([1, 'two', 3]));
  test('whole document', () => expect(set({ a: 1 }, '', [true])).toEqual([true]));
  test('escaped keys', () => expect(set({}, '/a~1b~0c', 1)).toEqual({ 'a/b~c': 1 }));
  test('the empty key', () => expect(set({}, '/', 1)).toEqual({ '': 1 }));
  test('does not mutate arrays', () => {
    const arr: Json = [1];
    set(arr, '/-', 2);
    set(arr, '/0', 9);
    expect(arr).toEqual([1]);
  });
  test('missing', () => {
    for (const p of ['/nope/x', '/a/b/3', '/a/b/9/x', '/a/b/01', '/a/b/-/x', '/a/b/0/x', '/a/b/x']) {
      expect(kindOf(() => set(doc, p, 1))).toBe('missing');
    }
  });
  test('malformed', () => {
    for (const p of ['a', '/~', '/a/~3']) expect(kindOf(() => set(doc, p, 1))).toBe('malformed');
  });
});
