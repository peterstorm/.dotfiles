// Test helpers. The hidden tests use a FakeScheduler, `deferred` and `flush` with
// exactly these semantics (they carry their own copy, so editing this file does not
// change them).

import type { Scheduler, TimerHandle } from './scheduler.ts';

/**
 * Lets every pending promise reaction run: resolves after the microtask queue has
 * drained completely. No wall-clock time is involved.
 */
export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}>;

/** A promise the test settles by hand. */
export const deferred = <T = void>(): Deferred<T> => {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, resolve, reject };
};

type Timer = { readonly at: number; readonly seq: number; readonly callback: () => void };

/**
 * A manual clock. Time starts at 0 and moves only through `advance`.
 *
 * - `setTimeout(cb, ms)` schedules `cb` at `now() + ms`; `ms` must be a finite number
 *   ≥ 0, otherwise it throws a RangeError.
 * - `advance(ms)` first drains the microtask queue (`flush`), so reactions already
 *   pending (for example a failure the queue has yet to observe) run before time moves.
 *   Then it moves time forward by `ms`, firing every timer that falls due on the way,
 *   one at a time, in order of due time and, for equal due times, in the order
 *   they were scheduled. Before each callback `now()` is set to that timer's due time;
 *   after each callback the microtask queue is drained (`flush`), so promise reactions
 *   caused by one timer run before the next timer fires. A timer scheduled during
 *   `advance` that falls due within the advanced span fires in the same call (so
 *   `advance(0)` fires zero-delay timers). Finally `now()` is the target time and the
 *   microtask queue is drained once more.
 * - `pendingTimers` is the number of timers scheduled and neither fired nor cleared.
 */
export class FakeScheduler implements Scheduler {
  #now = 0;
  #seq = 0;
  readonly #timers = new Map<TimerHandle, Timer>();

  readonly now = (): number => this.#now;

  readonly setTimeout = (callback: () => void, ms: number): TimerHandle => {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`bad delay ${ms}`);
    this.#seq += 1;
    this.#timers.set(this.#seq, { at: this.#now + ms, seq: this.#seq, callback });
    return this.#seq;
  };

  readonly clearTimeout = (handle: TimerHandle): void => {
    this.#timers.delete(handle);
  };

  get pendingTimers(): number {
    return this.#timers.size;
  }

  async advance(ms: number): Promise<void> {
    const target = this.#now + ms;
    await flush();
    for (;;) {
      let due: [TimerHandle, Timer] | undefined;
      for (const entry of this.#timers) {
        const [, t] = entry;
        if (t.at > target) continue;
        if (due === undefined || t.at < due[1].at || (t.at === due[1].at && t.seq < due[1].seq)) due = entry;
      }
      if (due === undefined) break;
      this.#timers.delete(due[0]);
      this.#now = due[1].at;
      due[1].callback();
      await flush();
    }
    this.#now = target;
    await flush();
  }
}
