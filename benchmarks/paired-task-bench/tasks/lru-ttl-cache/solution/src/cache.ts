export type EvictReason = 'capacity' | 'expired';

export type CacheOptions<K, V> = {
  capacity: number;
  ttlMs: number;
  now: () => number;
  onEvict?: (key: K, value: V, reason: EvictReason) => void;
};

type Entry<V> = { value: V; expiresAt: number };

// A Map iterates in insertion order: re-inserting a key makes it the most recent.
export class LruCache<K, V> {
  readonly #entries = new Map<K, Entry<V>>();
  readonly #options: CacheOptions<K, V>;
  // No entry expires before this, so a purge before it would find nothing.
  #earliestExpiry = Infinity;

  constructor(options: CacheOptions<K, V>) {
    if (!Number.isInteger(options.capacity) || options.capacity < 1) throw new RangeError('capacity must be a whole number ≥ 1');
    this.#options = options;
  }

  #expired(entry: Entry<V>): boolean {
    return this.#options.now() >= entry.expiresAt;
  }

  #live(key: K): Entry<V> | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (this.#expired(entry)) {
      this.#entries.delete(key);
      this.#options.onEvict?.(key, entry.value, 'expired');
      return undefined;
    }
    return entry;
  }

  #purgeExpired(): void {
    if (this.#options.now() < this.#earliestExpiry) return;
    for (const key of [...this.#entries.keys()]) this.#live(key);
    this.#earliestExpiry = [...this.#entries.values()].reduce((m, e) => Math.min(m, e.expiresAt), Infinity);
  }

  get size(): number {
    this.#purgeExpired();
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    const entry = this.#live(key);
    if (entry === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMs?: number): void {
    const expiresAt = this.#options.now() + (ttlMs ?? this.#options.ttlMs);
    if (this.#entries.has(key)) {
      this.#entries.delete(key);
    } else if (this.#entries.size >= this.#options.capacity) {
      this.#purgeExpired();
      if (this.#entries.size >= this.#options.capacity) {
        const oldest = this.#entries.keys().next();
        if (!oldest.done) {
          const victim = this.#entries.get(oldest.value);
          this.#entries.delete(oldest.value);
          if (victim !== undefined) this.#options.onEvict?.(oldest.value, victim.value, 'capacity');
        }
      }
    }
    this.#entries.set(key, { value, expiresAt });
    this.#earliestExpiry = Math.min(this.#earliestExpiry, expiresAt);
  }

  has(key: K): boolean {
    return this.#live(key) !== undefined;
  }

  delete(key: K): boolean {
    const entry = this.#live(key);
    if (entry === undefined) return false;
    this.#entries.delete(key);
    return true;
  }

  keys(): K[] {
    this.#purgeExpired();
    return [...this.#entries.keys()].reverse();
  }
}
