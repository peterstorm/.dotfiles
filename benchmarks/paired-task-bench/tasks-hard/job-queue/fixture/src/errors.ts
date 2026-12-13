/** A job's promise rejects with this when the job is cancelled (its signal aborted, or `clear`). */
export class CancelledError extends Error {
  override readonly name = 'CancelledError';
  /** The abort reason: `signal.reason` of the job's signal, or the argument of `clear`. */
  readonly reason: unknown;

  constructor(reason: unknown) {
    super('job cancelled');
    this.reason = reason;
  }
}

/** An attempt that ran longer than its `timeoutMs` fails with this. */
export class TimeoutError extends Error {
  override readonly name = 'TimeoutError';
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`attempt timed out after ${timeoutMs} ms`);
    this.timeoutMs = timeoutMs;
  }
}
