import type { Scheduler } from './scheduler.ts';

/** What a job's function receives on each attempt. */
export type JobContext = Readonly<{
  /** Aborted when this attempt is abandoned: the job is cancelled or the attempt times out. A new signal per attempt. */
  signal: AbortSignal;
  /** 1 for the first attempt, 2 for the first retry, … */
  attempt: number;
}>;

/** The work. It may return a value or a promise, or throw. */
export type JobFn<T> = (context: JobContext) => T | PromiseLike<T>;

/** Decides whether a failed attempt is retried (only asked while retries remain). */
export type RetryPredicate = (error: unknown, attempt: number) => boolean;

export type Backoff = Readonly<{
  /** Delay before the first retry. Finite, ≥ 0. */
  initialMs: number;
  /** Growth per further retry. Finite, ≥ 1. */
  factor: number;
  /** Upper bound on any delay. ≥ 0, may be Infinity. */
  maxMs: number;
}>;

export const DEFAULT_BACKOFF: Backoff = { initialMs: 100, factor: 2, maxMs: 30_000 };

export type QueueOptions = Readonly<{
  /** How many attempts may run at once. An integer ≥ 1. */
  concurrency: number;
  scheduler: Scheduler;
  /** Default number of retries per job. An integer ≥ 0; default 0. */
  retries?: number;
  /** Fields left out take their value from DEFAULT_BACKOFF. */
  backoff?: Partial<Backoff>;
  /** Default per-attempt timeout. A number > 0; Infinity (the default) means none. */
  timeoutMs?: number;
}>;

export type AddOptions = Readonly<{
  /** Higher runs first. A finite number; default 0. */
  priority?: number;
  /** Overrides the queue's `retries`. */
  retries?: number;
  /** Overrides the queue's `timeoutMs`. */
  timeoutMs?: number;
  /** Default: retry every failure while retries remain. */
  retryIf?: RetryPredicate;
  /** Cancels the job when aborted. */
  signal?: AbortSignal;
}>;
