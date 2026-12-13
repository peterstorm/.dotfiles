Implement the `LruCache` class in `src/cache.ts`. The constructor and method signatures are already there; implement them to this contract:

- `new LruCache<K, V>({ capacity, ttlMs, now })`: `capacity` is a whole number ≥ 1 (otherwise the constructor throws a `RangeError`); `ttlMs` is the default time to live, a positive number or `Infinity`; `now` is a clock returning milliseconds (tests pass a fake one).
- `set(key, value, ttlMs?)` stores or replaces the entry, which then expires `ttlMs` (or the default) after this call. It makes the key the most recently used. When a new key would exceed the capacity, expired entries are dropped first; if it is still full, the least recently used entry is evicted.
- `get(key)` returns the value, or `undefined` when the key is absent or expired. An expired entry is removed. A hit makes the key the most recently used.
- `has(key)` says whether `get` would return a value, but does **not** change recency.
- `delete(key)` removes the entry and returns whether a live entry was removed.
- `size` is the number of live (unexpired) entries.
- `keys()` returns the live keys from the most to the least recently used.
- An entry is expired when `now() >= setTime + ttlMs`.
- An `onEvict(key, value, reason)` callback, if given to the constructor, is called once for each entry evicted by capacity (`'capacity'`), and once for each expired entry when an operation finds it and removes it (`'expired'`), whichever operation that is (`get`, `has`, `delete`, `size`, `keys()` or `set` making room). So `delete` of an expired entry returns `false` and reports it `'expired'`. It is not called when `delete` removes a live entry, or when `set` replaces an existing key (live or expired).

`get`, `set`, `has` and `delete` must stay fast: a long run of operations on a full cache whose entries never expire must not scan the whole cache on every call.

Write tests in `src/cache.test.ts` and run them with `bun test`.
