import { describe, expect, test } from 'bun:test';
import { type EvictReason, LruCache } from '../src/cache.ts';

const clock = () => {
  let t = 1_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
};
const make = (capacity: number, ttlMs = Infinity) => {
  const c = clock();
  const evicted: Array<[string, number, EvictReason]> = [];
  const cache = new LruCache<string, number>({ capacity, ttlMs, now: c.now, onEvict: (k, v, r) => evicted.push([k, v, r]) });
  return { cache, c, evicted };
};

describe('construction', () => {
  test.each([0, -1, 1.5, Number.NaN])('capacity %p throws RangeError', (capacity) => {
    expect(() => new LruCache({ capacity, ttlMs: 1, now: () => 0 })).toThrow(RangeError);
  });
});

describe('LRU', () => {
  test('evicts the least recently used', () => {
    const { cache, evicted } = make(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a');
    cache.set('c', 3);
    expect(cache.keys()).toEqual(['c', 'a']);
    expect(evicted).toEqual([['b', 2, 'capacity']]);
  });
  test('has does not change recency', () => {
    const { cache } = make(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.has('a')).toBe(true);
    cache.set('c', 3);
    expect(cache.has('a')).toBe(false);
    expect(cache.keys()).toEqual(['c', 'b']);
  });
  test('replacing a key refreshes recency without eviction or callback', () => {
    const { cache, evicted } = make(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 10);
    expect(cache.size).toBe(2);
    expect(cache.keys()).toEqual(['a', 'b']);
    expect(cache.get('a')).toBe(10);
    expect(evicted).toEqual([]);
  });
  test('delete reports whether a live entry was removed and fires no callback', () => {
    const { cache, evicted } = make(2);
    cache.set('a', 1);
    expect(cache.delete('a')).toBe(true);
    expect(cache.delete('a')).toBe(false);
    expect(cache.size).toBe(0);
    expect(evicted).toEqual([]);
  });
  test('capacity 1', () => {
    const { cache } = make(1);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe(2);
  });
  test('falsy values are values', () => {
    const { cache } = make(3);
    cache.set('zero', 0);
    expect(cache.get('zero')).toBe(0);
    expect(cache.has('zero')).toBe(true);
  });
});

describe('TTL', () => {
  test('expires exactly at set time + ttl', () => {
    const { cache, c, evicted } = make(5, 100);
    cache.set('a', 1);
    c.advance(99);
    expect(cache.get('a')).toBe(1);
    c.advance(1);
    expect(cache.get('a')).toBeUndefined();
    expect(evicted).toEqual([['a', 1, 'expired']]);
    expect(cache.get('a')).toBeUndefined();
    expect(evicted.length).toBe(1);
  });
  test('get does not extend the ttl', () => {
    const { cache, c } = make(5, 100);
    cache.set('a', 1);
    c.advance(60);
    cache.get('a');
    c.advance(60);
    expect(cache.has('a')).toBe(false);
  });
  test('per-entry ttl overrides the default', () => {
    const { cache, c } = make(5, 100);
    cache.set('short', 1, 10);
    cache.set('long', 2, 1_000);
    c.advance(500);
    expect(cache.keys()).toEqual(['long']);
  });
  test('size and keys count live entries only', () => {
    const { cache, c } = make(5, 100);
    cache.set('a', 1);
    c.advance(50);
    cache.set('b', 2);
    c.advance(50);
    expect(cache.size).toBe(1);
    expect(cache.keys()).toEqual(['b']);
  });
  test('expired entries go before a live LRU victim', () => {
    const { cache, c, evicted } = make(2, 100);
    cache.set('old', 1);
    c.advance(10);
    cache.set('stale', 2, 5);
    c.advance(10);
    cache.set('new', 3);
    expect(cache.keys()).toEqual(['new', 'old']);
    expect(evicted).toEqual([['stale', 2, 'expired']]);
  });
  test('delete of an expired entry is false and reports it expired', () => {
    const { cache, c, evicted } = make(2, 10);
    cache.set('a', 1);
    c.advance(10);
    expect(cache.delete('a')).toBe(false);
    expect(evicted).toEqual([['a', 1, 'expired']]);
  });
  test('re-set after expiry starts a fresh ttl', () => {
    const { cache, c } = make(2, 10);
    cache.set('a', 1);
    c.advance(10);
    cache.set('a', 2);
    c.advance(9);
    expect(cache.get('a')).toBe(2);
  });
});

// The bound separates "no whole-cache scan per call" from a scan, not fast from slow:
// in the sandbox (4 CPUs) the reference takes ~2 s and a scan on every full set ~76 s
// (measured 2026-12-13), so 12 s leaves ~6x either way. The test's own timeout is
// higher still, so only the bound decides.
test('many operations stay fast', () => {
  const { cache } = make(10_000);
  const start = performance.now();
  for (let i = 0; i < 200_000; i += 1) {
    cache.set(`k${i % 15_000}`, i);
    cache.get(`k${(i * 7) % 15_000}`);
  }
  expect(performance.now() - start).toBeLessThan(12_000);
  expect(cache.size).toBe(10_000);
}, 120_000);
