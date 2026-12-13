// The queue's only way to know about time. JobQueue never calls the global
// setTimeout, clearTimeout, setInterval, Date.now or performance.now: it uses the
// Scheduler it is given, so tests drive it with FakeScheduler (src/testing.ts) and
// every ordering is deterministic.

/** Opaque handle returned by `Scheduler.setTimeout`. */
export type TimerHandle = number;

export type Scheduler = Readonly<{
  /** Current time in milliseconds. */
  now: () => number;
  /** Calls `callback` once, `ms` milliseconds from now (0 allowed). */
  setTimeout: (callback: () => void, ms: number) => TimerHandle;
  /** Cancels a timer that has not fired yet. Unknown or fired handles are ignored. */
  clearTimeout: (handle: TimerHandle) => void;
}>;

/** A Scheduler backed by the real event loop, for production use. */
export const systemScheduler = (): Scheduler => {
  const timers = new Map<TimerHandle, ReturnType<typeof globalThis.setTimeout>>();
  let next = 0;
  return {
    now: () => Date.now(),
    setTimeout: (callback, ms) => {
      next += 1;
      const handle = next;
      timers.set(
        handle,
        globalThis.setTimeout(() => {
          timers.delete(handle);
          callback();
        }, ms),
      );
      return handle;
    },
    clearTimeout: (handle) => {
      const timer = timers.get(handle);
      if (timer === undefined) return;
      globalThis.clearTimeout(timer);
      timers.delete(handle);
    },
  };
};
