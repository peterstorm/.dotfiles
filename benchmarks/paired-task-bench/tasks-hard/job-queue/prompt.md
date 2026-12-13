Implement the `JobQueue` class in `src/queue.ts`. The types are in `src/types.ts`, the errors in `src/errors.ts`, the scheduler port in `src/scheduler.ts`, and test helpers (`FakeScheduler`, `deferred`, `flush`) in `src/testing.ts`. Keep every exported name and signature; you may add private members and helper modules. The hidden tests drive the queue with a scheduler that behaves exactly like `FakeScheduler`, settle job promises by hand, and call `flush()` to let promise reactions run. Read `FakeScheduler`'s comment: it fixes the order in which timers fire.

## Terms

A **job** is one `add` call. Each run of its function is an **attempt**. A job is in exactly one state:

- **queued**: waiting to start an attempt;
- **running**: an attempt holds one of the `concurrency` slots;
- **delayed**: a failed attempt is waiting for its retry delay;
- **done**: its promise has settled. A done job never changes again.

`queued`, `running` and `delayed` are the counts of jobs in those states. The queue is **idle** when all three are 0.

## Construction and validation

`new JobQueue({ concurrency, scheduler, retries = 0, backoff, timeoutMs = Infinity })`. `backoff` fields left out take their value from `DEFAULT_BACKOFF` (`initialMs` 100, `factor` 2, `maxMs` 30000). The constructor throws a `RangeError` when: `concurrency` is not an integer ≥ 1; `retries` is not an integer ≥ 0; `initialMs` is not a finite number ≥ 0; `factor` is not a finite number ≥ 1; `maxMs` is NaN or < 0 (Infinity is allowed); `timeoutMs` is NaN or ≤ 0 (Infinity means no timeout).

`add(fn, { priority = 0, retries, timeoutMs, retryIf, signal })` throws a `RangeError` synchronously (it does not return a rejected promise) when `priority` is not a finite number, or a given `retries` or `timeoutMs` breaks the constructor's rule for it; such a call adds nothing and never calls `fn`. A given `retries` / `timeoutMs` overrides the queue's for this job. The `concurrency` getter returns the current limit. `setConcurrency(n)` throws a `RangeError` unless `n` is an integer ≥ 1, and then leaves the limit unchanged.

## Dispatch

**Dispatching** means: while the queue is not paused, `running < concurrency` and a job is queued, take the queued job with the **highest priority**; among equal priorities, the one that **entered the queued state earliest**; and start an attempt of it. A job enters the queued state when it is added, and again each time its retry delay elapses, so a retried job goes behind jobs of its priority that were already queued.

The queue dispatches synchronously, at the end of every operation that can free a slot or queue a job: in `add` (so `add` starts the job before returning when it may run), when it observes an attempt settle, when an attempt times out, when a running job is cancelled, when a retry delay elapses, in `resume`, and in `setConcurrency`. Raising the concurrency starts more attempts at once; lowering it never stops a running attempt, it only starts nothing new until `running` drops below it.

Dispatch must be safe against re-entrancy: a job's function, which is called synchronously, may call `add`, abort a signal or change the queue. An attempt holds its slot (counts in `running`) from just before its function is called.

If dispatch takes a job whose `signal` is already aborted (its abort listener has not run yet, for example when several jobs share one signal), it does not start it: it cancels it as a queued job (below) and continues with the next job.

## Starting an attempt and observing its end

Starting an attempt: increment the job's attempt number (1 for the first), create a fresh `AbortController` for the attempt, then, if the job's `timeoutMs` is finite, schedule the timeout with `scheduler.setTimeout(…, timeoutMs)`, then call `fn({ signal, attempt })` synchronously. A function that throws synchronously, or returns a plain value, is treated like one that returned a rejected or fulfilled promise; the queue observes its end asynchronously in either case (in a promise reaction, never inside the `fn` call).

When the queue observes the attempt's promise settle, and the attempt has not been abandoned (timed out or cancelled): it clears the attempt's timeout timer, frees the slot, then

- **fulfilled** with `v`: the job is done and its promise resolves with `v`;
- **rejected** with `e`: the attempt **failed** with `e` (retry rules below).

then dispatches.

## Timeouts

When an attempt's timeout timer fires while the attempt still runs, the attempt is **abandoned**: create `e = new TimeoutError(timeoutMs)`, abort the attempt's signal with reason `e`, free the slot, treat the attempt as failed with `e` (retry rules below), then dispatch. The slot is freed at once, whether or not `fn` ever settles. Whatever the abandoned attempt's promise does later is ignored, and must not cause an unhandled rejection.

## Retries and backoff

When attempt number `n` of a job fails with error `e`:

1. If `n ≤ retries` (the job's), retries remain: call `retryIf(e, n)` (when given; without it the answer is `true`). If it returns `true`, the job becomes **delayed** for `min(maxMs, initialMs × factor^(n−1))` ms, scheduled with `scheduler.setTimeout` (always through the scheduler, even for 0 ms). When that timer fires, the job enters the queued state and the queue dispatches.
2. If no retries remain, `retryIf` is not called and the job's promise rejects with `e`.
3. If `retryIf` returns `false`, the job's promise rejects with `e`. If `retryIf` throws `x`, the job's promise rejects with `x` and there is no retry.

So with `retries: 3` and the default backoff, a job that always fails runs at t = 0, 100, 300 and 700 (plus the time each attempt takes) and then rejects with the fourth attempt's error. A timeout is a failure like any other: `retryIf` sees the `TimeoutError`, and a job that times out on its last attempt rejects with that attempt's `TimeoutError` (the same object as that attempt's `signal.reason`).

## Cancellation

A job is cancelled when its `signal` aborts (the reason is `signal.reason`) or by `clear(reason)`. Its promise rejects with `new CancelledError(reason)`. Cancellation never retries. By state:

- `add` with a signal that is already aborted: `fn` is never called; `add` returns a promise rejected with `CancelledError(signal.reason)` and the job never counts as queued.
- **queued**: the job leaves the queue at once; `fn` is never called (again).
- **delayed**: the retry timer is cleared (`scheduler.clearTimeout`); the job never runs again.
- **running**: in this order, synchronously inside the `abort()` call: abort the attempt's signal with the same reason, clear the attempt's timeout timer, free the slot, reject the job's promise, then dispatch. So the next job starts before `abort()` returns. The abandoned attempt's later settlement is ignored (no unhandled rejection).
- **done**: nothing happens.

`clear(reason)` cancels every queued and delayed job, leaves running jobs alone, and returns how many jobs it cancelled.

## Pause, idle, timers

`pause()` stops dispatching (running attempts continue; retry timers still fire and queue their jobs). `resume()` dispatches before it returns. Both are idempotent; `isPaused` reports the state.

`onIdle()` returns a promise that resolves (with `undefined`) as soon as the queue is idle: at once if it is idle when called, otherwise at the first moment after the call when `queued`, `running` and `delayed` are all 0. A paused queue with queued jobs is not idle. An abandoned attempt (timed out, cancelled) does not count as running, even if its function is still going.

When the queue is idle it holds no scheduler timers: an attempt's timeout timer is cleared when the attempt ends in any way other than the timer firing, and a retry timer when its job is cancelled. Do not use the global timers or clock.

Write tests in `src/queue.test.ts` and run them with `bun test`.
