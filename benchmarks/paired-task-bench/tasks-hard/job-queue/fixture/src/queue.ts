// A job queue over an injected Scheduler. The full contract is in prompt.md (the
// task statement); the comments here summarise it.

import type { AddOptions, JobFn, QueueOptions } from './types.ts';

export class JobQueue {
  /** Throws a RangeError for an invalid option (see QueueOptions). */
  constructor(options: QueueOptions) {
    throw new Error('not implemented');
  }

  /**
   * Adds a job and returns a promise for its result. Throws a RangeError (synchronously)
   * for an invalid option. Starts the job before returning when the dispatch rule allows.
   */
  add<T>(fn: JobFn<T>, options?: AddOptions): Promise<T> {
    throw new Error('not implemented');
  }

  /** Jobs waiting to start (not running, not waiting for a retry delay). */
  get queued(): number {
    throw new Error('not implemented');
  }

  /** Attempts holding a slot. */
  get running(): number {
    throw new Error('not implemented');
  }

  /** Jobs waiting for a retry delay to elapse. */
  get delayed(): number {
    throw new Error('not implemented');
  }

  get concurrency(): number {
    throw new Error('not implemented');
  }

  /** Changes the concurrency (RangeError unless an integer ≥ 1) and dispatches. */
  setConcurrency(concurrency: number): void {
    throw new Error('not implemented');
  }

  get isPaused(): boolean {
    throw new Error('not implemented');
  }

  /** Stops starting attempts. Running attempts continue. */
  pause(): void {
    throw new Error('not implemented');
  }

  /** Starts attempts again (dispatches before returning). */
  resume(): void {
    throw new Error('not implemented');
  }

  /** Cancels every queued and delayed job (not running ones); returns how many. */
  clear(reason?: unknown): number {
    throw new Error('not implemented');
  }

  /** Resolves when nothing is queued, running or delayed. */
  onIdle(): Promise<void> {
    throw new Error('not implemented');
  }
}
