export type EvictReason = 'capacity' | 'expired';

export type CacheOptions<K, V> = {
  capacity: number;
  ttlMs: number;
  now: () => number;
  onEvict?: (key: K, value: V, reason: EvictReason) => void;
};

export class LruCache<K, V> {
  constructor(options: CacheOptions<K, V>) {
    throw new Error('not implemented');
  }

  get size(): number {
    throw new Error('not implemented');
  }

  get(key: K): V | undefined {
    throw new Error('not implemented');
  }

  set(key: K, value: V, ttlMs?: number): void {
    throw new Error('not implemented');
  }

  has(key: K): boolean {
    throw new Error('not implemented');
  }

  delete(key: K): boolean {
    throw new Error('not implemented');
  }

  keys(): K[] {
    throw new Error('not implemented');
  }
}
