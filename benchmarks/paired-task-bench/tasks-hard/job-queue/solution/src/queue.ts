// A job queue over an injected Scheduler: priorities with FIFO ties, retries with
// exponential backoff, per-attempt timeouts, cancellation by AbortSignal, onIdle.

import { CancelledError, TimeoutError } from './errors.ts';
import type { Scheduler, TimerHandle } from './scheduler.ts';
import { type AddOptions, type Backoff, DEFAULT_BACKOFF, type JobFn, type QueueOptions, type RetryPredicate } from './types.ts';

// One running attempt. `abandoned` is set when it times out or is cancelled, so its
// later settlement is ignored.
type Attempt = {
  readonly controller: AbortController;
  timer: TimerHandle | undefined;
  abandoned: boolean;
};

type JobState =
  | { readonly kind: 'queued'; readonly order: number }
  | { readonly kind: 'running'; readonly attempt: Attempt }
  | { readonly kind: 'delayed'; readonly timer: TimerHandle }
  | { readonly kind: 'done' };

type Job = {
  readonly fn: JobFn<unknown>;
  readonly priority: number;
  readonly retries: number;
  readonly timeoutMs: number;
  readonly retryIf: RetryPredicate | undefined;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly onAbort: () => void;
  attempts: number;
  state: JobState;
};

const checkConcurrency = (n: number): number => {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`concurrency must be an integer >= 1, got ${n}`);
  return n;
};
const checkRetries = (n: number): number => {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`retries must be an integer >= 0, got ${n}`);
  return n;
};
const checkTimeout = (n: number): number => {
  if (Number.isNaN(n) || !(n > 0)) throw new RangeError(`timeoutMs must be > 0, got ${n}`);
  return n;
};
const checkBackoff = (partial: Partial<Backoff> | undefined): Backoff => {
  const b = { ...DEFAULT_BACKOFF, ...partial };
  if (!Number.isFinite(b.initialMs) || b.initialMs < 0) throw new RangeError(`backoff.initialMs invalid: ${b.initialMs}`);
  if (!Number.isFinite(b.factor) || b.factor < 1) throw new RangeError(`backoff.factor invalid: ${b.factor}`);
  if (Number.isNaN(b.maxMs) || b.maxMs < 0) throw new RangeError(`backoff.maxMs invalid: ${b.maxMs}`);
  return b;
};

// Queued jobs ordered by priority (high first), then by queue-entry order.
const before = (a: Job, b: Job): boolean => {
  if (a.priority !== b.priority) return a.priority > b.priority;
  return orderOf(a) < orderOf(b);
};
const orderOf = (job: Job): number => (job.state.kind === 'queued' ? job.state.order : Number.POSITIVE_INFINITY);

export class JobQueue {
  readonly #scheduler: Scheduler;
  readonly #retries: number;
  readonly #backoff: Backoff;
  readonly #timeoutMs: number;
  #concurrency: number;
  #paused = false;
  #nextOrder = 0;
  #running = 0;
  // Jobs waiting for a retry delay.
  readonly #delayedJobs = new Set<Job>();
  // Sorted by `before`: the next job to start is at index 0.
  readonly #queue: Job[] = [];
  #idleWaiters: Array<() => void> = [];

  constructor(options: QueueOptions) {
    this.#concurrency = checkConcurrency(options.concurrency);
    this.#scheduler = options.scheduler;
    this.#retries = checkRetries(options.retries ?? 0);
    this.#backoff = checkBackoff(options.backoff);
    this.#timeoutMs = checkTimeout(options.timeoutMs ?? Number.POSITIVE_INFINITY);
  }

  add<T>(fn: JobFn<T>, options: AddOptions = {}): Promise<T> {
    const priority = options.priority ?? 0;
    if (!Number.isFinite(priority)) throw new RangeError(`priority must be finite, got ${priority}`);
    const retries = options.retries === undefined ? this.#retries : checkRetries(options.retries);
    const timeoutMs = options.timeoutMs === undefined ? this.#timeoutMs : checkTimeout(options.timeoutMs);
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const signal = options.signal;
    if (signal?.aborted) {
      reject(new CancelledError(signal.reason));
      return promise;
    }
    const job: Job = {
      fn,
      priority,
      retries,
      timeoutMs,
      retryIf: options.retryIf,
      signal,
      resolve: resolve as (value: unknown) => void,
      reject,
      onAbort: () => this.#cancel(job, signal?.reason),
      attempts: 0,
      state: { kind: 'done' },
    };
    signal?.addEventListener('abort', job.onAbort, { once: true });
    this.#enqueue(job);
    this.#dispatch();
    return promise;
  }

  get queued(): number {
    return this.#queue.length;
  }

  get running(): number {
    return this.#running;
  }

  get delayed(): number {
    return this.#delayedJobs.size;
  }

  get concurrency(): number {
    return this.#concurrency;
  }

  setConcurrency(concurrency: number): void {
    this.#concurrency = checkConcurrency(concurrency);
    this.#dispatch();
  }

  get isPaused(): boolean {
    return this.#paused;
  }

  pause(): void {
    this.#paused = true;
  }

  resume(): void {
    this.#paused = false;
    this.#dispatch();
  }

  clear(reason?: unknown): number {
    const victims = [...this.#queue, ...this.#delayedJobs];
    for (const job of victims) this.#cancel(job, reason);
    return victims.length;
  }

  onIdle(): Promise<void> {
    if (this.#isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  #isIdle(): boolean {
    return this.#queue.length === 0 && this.#running === 0 && this.#delayedJobs.size === 0;
  }

  #settleIdle(): void {
    if (!this.#isIdle() || this.#idleWaiters.length === 0) return;
    const waiters = this.#idleWaiters;
    this.#idleWaiters = [];
    for (const wake of waiters) wake();
  }

  #enqueue(job: Job): void {
    this.#nextOrder += 1;
    job.state = { kind: 'queued', order: this.#nextOrder };
    // Binary search for the first index whose job comes after this one.
    let lo = 0;
    let hi = this.#queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const other = this.#queue[mid];
      if (other !== undefined && before(other, job)) lo = mid + 1;
      else hi = mid;
    }
    this.#queue.splice(lo, 0, job);
  }

  #dispatch(): void {
    while (!this.#paused && this.#running < this.#concurrency) {
      const job = this.#queue.shift();
      if (job === undefined) break;
      if (job.signal?.aborted) {
        this.#finish(job, false, new CancelledError(job.signal.reason));
        continue;
      }
      this.#start(job);
    }
    this.#settleIdle();
  }

  #start(job: Job): void {
    job.attempts += 1;
    const attempt: Attempt = { controller: new AbortController(), timer: undefined, abandoned: false };
    job.state = { kind: 'running', attempt };
    this.#running += 1;
    if (Number.isFinite(job.timeoutMs)) {
      attempt.timer = this.#scheduler.setTimeout(() => this.#timedOut(job, attempt), job.timeoutMs);
    }
    let outcome: Promise<unknown>;
    try {
      outcome = Promise.resolve(job.fn({ signal: attempt.controller.signal, attempt: job.attempts }));
    } catch (error) {
      outcome = Promise.reject(error);
    }
    outcome.then(
      (value) => this.#settled(job, attempt, true, value),
      (error: unknown) => this.#settled(job, attempt, false, error),
    );
  }

  #settled(job: Job, attempt: Attempt, fulfilled: boolean, value: unknown): void {
    if (attempt.abandoned) return;
    attempt.abandoned = true;
    if (attempt.timer !== undefined) this.#scheduler.clearTimeout(attempt.timer);
    this.#running -= 1;
    if (fulfilled) this.#finish(job, true, value);
    else this.#failed(job, value);
    this.#dispatch();
  }

  #timedOut(job: Job, attempt: Attempt): void {
    if (attempt.abandoned) return;
    attempt.abandoned = true;
    attempt.timer = undefined;
    const error = new TimeoutError(job.timeoutMs);
    attempt.controller.abort(error);
    this.#running -= 1;
    this.#failed(job, error);
    this.#dispatch();
  }

  #failed(job: Job, error: unknown): void {
    const n = job.attempts;
    if (n > job.retries) {
      this.#finish(job, false, error);
      return;
    }
    let retry = true;
    if (job.retryIf !== undefined) {
      try {
        retry = job.retryIf(error, n) === true;
      } catch (thrown) {
        this.#finish(job, false, thrown);
        return;
      }
    }
    if (!retry) {
      this.#finish(job, false, error);
      return;
    }
    const { initialMs, factor, maxMs } = this.#backoff;
    const delay = Math.min(maxMs, initialMs * factor ** (n - 1));
    this.#delayedJobs.add(job);
    const timer = this.#scheduler.setTimeout(() => {
      this.#delayedJobs.delete(job);
      this.#enqueue(job);
      this.#dispatch();
    }, delay);
    job.state = { kind: 'delayed', timer };
  }

  #cancel(job: Job, reason: unknown): void {
    const state = job.state;
    switch (state.kind) {
      case 'queued': {
        const index = this.#queue.indexOf(job);
        if (index >= 0) this.#queue.splice(index, 1);
        this.#finish(job, false, new CancelledError(reason));
        this.#settleIdle();
        return;
      }
      case 'delayed':
        this.#scheduler.clearTimeout(state.timer);
        this.#delayedJobs.delete(job);
        this.#finish(job, false, new CancelledError(reason));
        this.#settleIdle();
        return;
      case 'running': {
        const attempt = state.attempt;
        attempt.abandoned = true;
        attempt.controller.abort(reason);
        if (attempt.timer !== undefined) this.#scheduler.clearTimeout(attempt.timer);
        attempt.timer = undefined;
        this.#running -= 1;
        this.#finish(job, false, new CancelledError(reason));
        this.#dispatch();
        return;
      }
      case 'done':
        return;
      default:
        return assertNever(state);
    }
  }

  #finish(job: Job, fulfilled: boolean, value: unknown): void {
    job.state = { kind: 'done' };
    job.signal?.removeEventListener('abort', job.onAbort);
    if (fulfilled) job.resolve(value);
    else job.reject(value);
  }
}

const assertNever = (x: never): never => {
  throw new Error(`unreachable: ${JSON.stringify(x)}`);
};
