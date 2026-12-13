import { describe, expect, test } from 'bun:test';
import { CancelledError, TimeoutError } from '../src/errors.ts';
import { JobQueue } from '../src/queue.ts';
import type { Scheduler, TimerHandle } from '../src/scheduler.ts';
import type { JobContext, QueueOptions } from '../src/types.ts';

// --- The hidden tests' own scheduler: the semantics of FakeScheduler in src/testing.ts,
// implemented independently so editing that file changes nothing here.

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const deferred = <T = void>() => Promise.withResolvers<T>();

class FakeScheduler implements Scheduler {
  private clock = 0;
  private issued = 0;
  // Live timers kept sorted by (due time, handle); handles grow with scheduling order.
  private live: Array<{ handle: TimerHandle; due: number; run: () => void }> = [];
  readonly now = (): number => this.clock;
  readonly setTimeout = (run: () => void, ms: number): TimerHandle => {
    if (!(ms >= 0 && ms < Number.POSITIVE_INFINITY)) throw new RangeError(`bad delay ${ms}`);
    this.issued += 1;
    const timer = { handle: this.issued, due: this.clock + ms, run };
    const at = this.live.findIndex((t) => t.due > timer.due);
    this.live.splice(at === -1 ? this.live.length : at, 0, timer);
    return timer.handle;
  };
  readonly clearTimeout = (handle: TimerHandle): void => {
    this.live = this.live.filter((t) => t.handle !== handle);
  };
  get pendingTimers(): number {
    return this.live.length;
  }
  async advance(ms: number): Promise<void> {
    const until = this.clock + ms;
    await flush();
    let next = this.live[0];
    while (next !== undefined && next.due <= until) {
      this.live.shift();
      this.clock = next.due;
      next.run();
      await flush();
      next = this.live[0];
    }
    this.clock = until;
    await flush();
  }
}

// --- Harness

type Outcome = { state: 'pending' } | { state: 'fulfilled'; value: unknown } | { state: 'rejected'; error: unknown };

// Observes a job promise without leaving a rejection unhandled.
const track = (p: Promise<unknown>) => {
  const box: { current: Outcome } = { current: { state: 'pending' } };
  p.then(
    (value) => {
      box.current = { state: 'fulfilled', value };
    },
    (error: unknown) => {
      box.current = { state: 'rejected', error };
    },
  );
  return box;
};

const setup = (options: Partial<QueueOptions> = {}) => {
  const scheduler = new FakeScheduler();
  const queue = new JobQueue({ concurrency: 1, scheduler, ...options });
  const log: string[] = [];
  return { scheduler, queue, log };
};

const counts = (q: JobQueue) => ({ queued: q.queued, running: q.running, delayed: q.delayed });

// A job that logs its start and waits on a gate the test opens.
const gated = (log: string[], name: string, gate: Promise<unknown>) => (ctx: JobContext) => {
  log.push(`${name}#${ctx.attempt}`);
  return gate;
};

// A job whose attempt k runs plan[k-1].ms on the scheduler, then succeeds (value: name)
// or fails (Error `${name}#${attempt}`). It logs starts and aborts with the time, and
// clears its own timer when aborted.
type Step = { ms: number; ok: boolean };
const work = (scheduler: FakeScheduler, log: string[], name: string, plan: readonly Step[]) => (ctx: JobContext) => {
  const step = plan[ctx.attempt - 1] ?? { ms: 0, ok: false };
  log.push(`${scheduler.now()} start ${name}#${ctx.attempt}`);
  return new Promise<string>((resolve, reject) => {
    const timer = scheduler.setTimeout(() => (step.ok ? resolve(name) : reject(new Error(`${name}#${ctx.attempt}`))), step.ms);
    ctx.signal.addEventListener('abort', () => {
      const r: unknown = ctx.signal.reason;
      log.push(`${scheduler.now()} abort ${name}#${ctx.attempt} ${r instanceof Error ? r.name : String(r)}`);
      scheduler.clearTimeout(timer);
    });
  });
};

const neverEnds = () => new Promise<never>(() => {});

// --- Validation

describe('validation', () => {
  const base = { concurrency: 1, scheduler: new FakeScheduler() };
  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('concurrency %p throws RangeError', (concurrency) => {
    expect(() => new JobQueue({ ...base, concurrency })).toThrow(RangeError);
  });
  test.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])('retries %p throws RangeError', (retries) => {
    expect(() => new JobQueue({ ...base, retries })).toThrow(RangeError);
  });
  test.each([
    { initialMs: -1 },
    { initialMs: Number.NaN },
    { initialMs: Number.POSITIVE_INFINITY },
    { factor: 0.5 },
    { factor: Number.NaN },
    { factor: Number.POSITIVE_INFINITY },
    { maxMs: -1 },
    { maxMs: Number.NaN },
  ])('backoff %p throws RangeError', (backoff) => {
    expect(() => new JobQueue({ ...base, backoff })).toThrow(RangeError);
  });
  test.each([0, -5, Number.NaN])('timeoutMs %p throws RangeError', (timeoutMs) => {
    expect(() => new JobQueue({ ...base, timeoutMs })).toThrow(RangeError);
  });
  test('boundary values are accepted', () => {
    expect(
      () =>
        new JobQueue({
          ...base,
          concurrency: 1,
          retries: 0,
          backoff: { initialMs: 0, factor: 1, maxMs: Number.POSITIVE_INFINITY },
          timeoutMs: Number.POSITIVE_INFINITY,
        }),
    ).not.toThrow();
    expect(() => new JobQueue({ ...base, backoff: { maxMs: 0 }, timeoutMs: 0.5 })).not.toThrow();
  });
  test.each([
    { priority: Number.NaN },
    { priority: Number.POSITIVE_INFINITY },
    { priority: Number.NEGATIVE_INFINITY },
    { retries: -1 },
    { retries: 1.5 },
    { timeoutMs: 0 },
    { timeoutMs: Number.NaN },
  ])('add with %p throws RangeError synchronously and queues nothing', (options) => {
    const { queue } = setup();
    let called = false;
    expect(() =>
      queue.add(() => {
        called = true;
      }, options),
    ).toThrow(RangeError);
    expect(called).toBe(false);
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 0 });
  });
  test('setConcurrency rejects a non-integer or < 1 and keeps the old value', () => {
    const { queue } = setup({ concurrency: 3 });
    expect(() => queue.setConcurrency(0)).toThrow(RangeError);
    expect(() => queue.setConcurrency(2.5)).toThrow(RangeError);
    expect(queue.concurrency).toBe(3);
  });
});

// --- Dispatch

describe('dispatch', () => {
  test('add starts the job synchronously when a slot is free', () => {
    const { queue, log } = setup({ concurrency: 2 });
    track(queue.add(gated(log, 'a', neverEnds())));
    expect(log).toEqual(['a#1']);
    track(queue.add(gated(log, 'b', neverEnds())));
    track(queue.add(gated(log, 'c', neverEnds())));
    expect(log).toEqual(['a#1', 'b#1']);
    expect(counts(queue)).toEqual({ queued: 1, running: 2, delayed: 0 });
  });

  test('priority first, FIFO among equal priorities, any finite number', async () => {
    const { queue, log } = setup();
    const gate = deferred();
    track(queue.add(gated(log, 'blocker', gate.promise)));
    const plan: Array<[string, number]> = [
      ['p0-a', 0],
      ['neg', -2.5],
      ['p3-a', 3],
      ['p0-b', 0],
      ['frac', 0.5],
      ['p3-b', 3],
      ['p0-c', 0],
      ['neg-b', -2.5],
    ];
    for (const [name, priority] of plan) track(queue.add(gated(log, name, Promise.resolve()), { priority }));
    gate.resolve();
    await flush();
    expect(log).toEqual(['blocker#1', 'p3-a#1', 'p3-b#1', 'frac#1', 'p0-a#1', 'p0-b#1', 'p0-c#1', 'neg#1', 'neg-b#1']);
  });

  test('slots freed out of order are refilled by priority', async () => {
    const { queue, log } = setup({ concurrency: 3 });
    const gates = [deferred(), deferred(), deferred()];
    gates.forEach((g, i) => track(queue.add(gated(log, `r${i}`, g.promise))));
    track(queue.add(gated(log, 'low', neverEnds()), { priority: -1 }));
    track(queue.add(gated(log, 'mid', neverEnds())));
    track(queue.add(gated(log, 'high', neverEnds()), { priority: 1 }));
    gates[2]?.resolve();
    await flush();
    expect(log.slice(3)).toEqual(['high#1']);
    gates[0]?.resolve();
    await flush();
    expect(log.slice(3)).toEqual(['high#1', 'mid#1']);
    gates[1]?.resolve();
    await flush();
    expect(log.slice(3)).toEqual(['high#1', 'mid#1', 'low#1']);
  });

  test('resolves with the value; a plain return value counts as fulfilled', async () => {
    const { queue } = setup({ concurrency: 2 });
    const a = track(queue.add(() => 42));
    const b = track(queue.add(async () => 'x'));
    expect(a.current).toEqual({ state: 'pending' });
    await flush();
    expect(a.current).toEqual({ state: 'fulfilled', value: 42 });
    expect(b.current).toEqual({ state: 'fulfilled', value: 'x' });
  });

  test('a synchronous throw is a failure observed asynchronously; non-Error reasons pass through', async () => {
    const { queue } = setup();
    const reason = { code: 7 };
    const p = track(
      queue.add(() => {
        throw reason;
      }),
    );
    expect(queue.running).toBe(1);
    expect(p.current).toEqual({ state: 'pending' });
    await flush();
    expect(p.current).toEqual({ state: 'rejected', error: reason });
    expect(queue.running).toBe(0);
  });

  test('re-entrant add from a job function: the slot is held before fn runs, FIFO still applies', async () => {
    const { queue, log } = setup({ concurrency: 2 });
    queue.pause();
    track(
      queue.add((ctx) => {
        log.push(`b#${ctx.attempt}`);
        track(queue.add(gated(log, 'd', neverEnds())));
        return neverEnds();
      }),
    );
    track(queue.add(gated(log, 'c', neverEnds())));
    queue.resume();
    expect(log).toEqual(['b#1', 'c#1']);
    expect(counts(queue)).toEqual({ queued: 1, running: 2, delayed: 0 });
  });

  test('re-entrant add of a higher-priority job takes the free slot', () => {
    const { queue, log } = setup({ concurrency: 2 });
    queue.pause();
    track(
      queue.add(() => {
        log.push('b#1');
        track(queue.add(gated(log, 'd', neverEnds()), { priority: 5 }));
        return neverEnds();
      }),
    );
    track(queue.add(gated(log, 'c', neverEnds())));
    queue.resume();
    expect(log).toEqual(['b#1', 'd#1']);
    expect(counts(queue)).toEqual({ queued: 1, running: 2, delayed: 0 });
  });

  test('raising concurrency starts jobs at once; lowering never stops running ones', async () => {
    const { queue, log } = setup({ concurrency: 1 });
    const gates = [deferred(), deferred(), deferred(), deferred(), deferred()];
    gates.forEach((g, i) => track(queue.add(gated(log, `j${i}`, g.promise))));
    expect(log).toEqual(['j0#1']);
    queue.setConcurrency(3);
    expect(queue.concurrency).toBe(3);
    expect(log).toEqual(['j0#1', 'j1#1', 'j2#1']);
    queue.setConcurrency(1);
    expect(queue.running).toBe(3);
    gates[0]?.resolve();
    gates[1]?.resolve();
    await flush();
    expect(log.length).toBe(3);
    expect(queue.running).toBe(1);
    gates[2]?.resolve();
    await flush();
    expect(log).toEqual(['j0#1', 'j1#1', 'j2#1', 'j3#1']);
  });

  test('pause stops starting attempts; resume dispatches before returning; both idempotent', async () => {
    const { queue, log } = setup({ concurrency: 2 });
    queue.pause();
    queue.pause();
    expect(queue.isPaused).toBe(true);
    track(queue.add(gated(log, 'a', neverEnds())));
    track(queue.add(gated(log, 'b', neverEnds())));
    track(queue.add(gated(log, 'c', neverEnds())));
    expect(log).toEqual([]);
    expect(queue.queued).toBe(3);
    queue.resume();
    expect(queue.isPaused).toBe(false);
    expect(log).toEqual(['a#1', 'b#1']);
    queue.resume();
    expect(log).toEqual(['a#1', 'b#1']);
  });

  test('running attempts finish while paused, but free slots stay empty', async () => {
    const { queue, log } = setup();
    const gate = deferred<string>();
    const a = track(queue.add(gated(log, 'a', gate.promise)));
    track(queue.add(gated(log, 'b', neverEnds())));
    queue.pause();
    gate.resolve('A');
    await flush();
    expect(a.current).toEqual({ state: 'fulfilled', value: 'A' });
    expect(log).toEqual(['a#1']);
    expect(counts(queue)).toEqual({ queued: 1, running: 0, delayed: 0 });
  });
});

// --- Retries and backoff

describe('retries', () => {
  const alwaysFails = (scheduler: FakeScheduler, startedAt: number[]) => (ctx: JobContext) => {
    startedAt.push(scheduler.now());
    throw new Error(`fail ${ctx.attempt}`);
  };

  test('backoff is min(maxMs, initialMs * factor^(n-1)); the last error rejects', async () => {
    const { queue, scheduler } = setup({ retries: 5, backoff: { initialMs: 50, factor: 3, maxMs: 1000 } });
    const startedAt: number[] = [];
    const p = track(queue.add(alwaysFails(scheduler, startedAt)));
    await scheduler.advance(10_000);
    expect(startedAt).toEqual([0, 50, 200, 650, 1650, 2650]);
    expect(p.current.state).toBe('rejected');
    expect((p.current as { error: Error }).error.message).toBe('fail 6');
  });

  test('partial backoff takes the other fields from the defaults', async () => {
    const { queue, scheduler } = setup({ retries: 3, backoff: { factor: 3 } });
    const startedAt: number[] = [];
    track(queue.add(alwaysFails(scheduler, startedAt)));
    await scheduler.advance(100_000);
    expect(startedAt).toEqual([0, 100, 400, 1300]);
  });

  test('default backoff caps at 30 s', async () => {
    const { queue, scheduler } = setup({ retries: 11 });
    const startedAt: number[] = [];
    track(queue.add(alwaysFails(scheduler, startedAt)));
    await scheduler.advance(1_000_000);
    const gaps = startedAt.slice(1).map((t, i) => t - (startedAt[i] ?? 0));
    expect(gaps).toEqual([100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 30000, 30000]);
  });

  test('a 0 ms retry still waits for the scheduler to run its timer', async () => {
    const { queue, scheduler } = setup({ retries: 1, backoff: { initialMs: 0 } });
    const startedAt: number[] = [];
    track(queue.add(alwaysFails(scheduler, startedAt)));
    await flush();
    expect(startedAt).toEqual([0]);
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 1 });
    await scheduler.advance(0);
    expect(startedAt).toEqual([0, 0]);
  });

  test('the delay counts from when the failure is observed', async () => {
    const { queue, scheduler, log } = setup({ retries: 1 });
    track(queue.add(work(scheduler, log, 'a', [{ ms: 30, ok: false }, { ms: 5, ok: true }])));
    await scheduler.advance(1_000);
    expect(log).toEqual(['0 start a#1', '130 start a#2']);
  });

  test('per-job retries override the queue default in both directions', async () => {
    const { queue, scheduler } = setup({ retries: 3, concurrency: 2 });
    const none: number[] = [];
    const one: number[] = [];
    const p = track(queue.add(alwaysFails(scheduler, none), { retries: 0 }));
    await scheduler.advance(10_000);
    expect(none).toEqual([0]);
    expect(p.current.state).toBe('rejected');
    const q2 = setup({ retries: 0 });
    track(q2.queue.add(alwaysFails(q2.scheduler, one), { retries: 1 }));
    await q2.scheduler.advance(10_000);
    expect(one).toEqual([0, 100]);
  });

  test('retryIf is asked with (error, attempt) only while retries remain', async () => {
    const { queue, scheduler } = setup({ retries: 2 });
    const asked: Array<[string, number]> = [];
    const p = track(
      queue.add(
        (ctx) => {
          throw new Error(`e${ctx.attempt}`);
        },
        {
          retryIf: (error, attempt) => {
            asked.push([(error as Error).message, attempt]);
            return true;
          },
        },
      ),
    );
    await scheduler.advance(10_000);
    expect(asked).toEqual([
      ['e1', 1],
      ['e2', 2],
    ]);
    expect((p.current as { error: Error }).error.message).toBe('e3');
  });

  test('retryIf returning false rejects with the error at once', async () => {
    const { queue, scheduler } = setup({ retries: 5 });
    const startedAt: number[] = [];
    const p = track(queue.add(alwaysFails(scheduler, startedAt), { retryIf: (_e, attempt) => attempt < 2 }));
    await scheduler.advance(10_000);
    expect(startedAt).toEqual([0, 100]);
    expect((p.current as { error: Error }).error.message).toBe('fail 2');
    expect(scheduler.pendingTimers).toBe(0);
  });

  test('retryIf throwing rejects with what it threw and does not retry', async () => {
    const { queue, scheduler } = setup({ retries: 5 });
    const thrown = new Error('predicate broke');
    const startedAt: number[] = [];
    const p = track(
      queue.add(alwaysFails(scheduler, startedAt), {
        retryIf: () => {
          throw thrown;
        },
      }),
    );
    await scheduler.advance(10_000);
    expect(startedAt).toEqual([0]);
    expect(p.current).toEqual({ state: 'rejected', error: thrown });
  });

  test('a delayed job holds no slot', async () => {
    const { queue, scheduler, log } = setup({ retries: 1 });
    track(queue.add(work(scheduler, log, 'a', [{ ms: 10, ok: false }, { ms: 10, ok: true }])));
    track(queue.add(work(scheduler, log, 'b', [{ ms: 20, ok: true }])));
    await scheduler.advance(10);
    expect(counts(queue)).toEqual({ queued: 0, running: 1, delayed: 1 });
    expect(log).toEqual(['0 start a#1', '10 start b#1']);
  });

  test('a retried job re-enters behind jobs of its priority already queued', async () => {
    const { queue, scheduler, log } = setup({ retries: 1, backoff: { initialMs: 10 } });
    track(queue.add(work(scheduler, log, 'a', [{ ms: 0, ok: false }, { ms: 1, ok: true }])));
    track(queue.add(work(scheduler, log, 'b', [{ ms: 50, ok: true }])));
    await scheduler.advance(5);
    track(queue.add(work(scheduler, log, 'c', [{ ms: 1, ok: true }])));
    await scheduler.advance(100);
    expect(log).toEqual(['0 start a#1', '0 start b#1', '50 start c#1', '51 start a#2']);
  });

  test('a retried job with higher priority goes ahead of earlier queued jobs', async () => {
    const { queue, scheduler, log } = setup({ retries: 1, backoff: { initialMs: 10 } });
    track(queue.add(work(scheduler, log, 'a', [{ ms: 0, ok: false }, { ms: 1, ok: true }]), { priority: 1 }));
    track(queue.add(work(scheduler, log, 'b', [{ ms: 50, ok: true }])));
    await scheduler.advance(5);
    track(queue.add(work(scheduler, log, 'c', [{ ms: 1, ok: true }])));
    await scheduler.advance(100);
    expect(log).toEqual(['0 start a#1', '0 start b#1', '50 start a#2', '51 start c#1']);
  });
});

// --- Timeouts

describe('timeouts', () => {
  test('a timed-out attempt is aborted with a TimeoutError, frees its slot at once, and rejects with that error', async () => {
    const { queue, scheduler, log } = setup({ timeoutMs: 50 });
    let seen: AbortSignal | undefined;
    const late = deferred<string>();
    const a = track(
      queue.add((ctx) => {
        seen = ctx.signal;
        return late.promise;
      }),
    );
    track(queue.add(work(scheduler, log, 'b', [{ ms: 10, ok: true }])));
    await scheduler.advance(49);
    expect(seen?.aborted).toBe(false);
    await scheduler.advance(1);
    expect(seen?.aborted).toBe(true);
    expect(log).toEqual(['50 start b#1']);
    expect(a.current.state).toBe('rejected');
    const error = (a.current as { error: unknown }).error;
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).timeoutMs).toBe(50);
    expect(seen?.reason).toBe(error);
    late.resolve('too late');
    await flush();
    expect(a.current).toEqual({ state: 'rejected', error });
  });

  test('a late rejection of a timed-out attempt is ignored and not unhandled', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 10 });
    const late = deferred<string>();
    const a = track(queue.add(() => late.promise));
    await scheduler.advance(10);
    const first = a.current;
    late.reject(new Error('late'));
    await flush();
    await flush();
    expect(a.current).toBe(first);
    expect((first as { error: unknown }).error).toBeInstanceOf(TimeoutError);
  });

  test('a job finishing at exactly its timeout loses: the timeout timer was scheduled first', async () => {
    const { queue, scheduler, log } = setup();
    const a = track(queue.add(work(scheduler, log, 'a', [{ ms: 40, ok: true }]), { timeoutMs: 40 }));
    await scheduler.advance(40);
    expect((a.current as { error: unknown }).error).toBeInstanceOf(TimeoutError);
    expect(log).toEqual(['0 start a#1', '40 abort a#1 TimeoutError']);
  });

  test('timeouts are failures: retryIf sees them, each attempt gets a fresh signal and timer', async () => {
    const { queue, scheduler, log } = setup({ timeoutMs: 50, retries: 1 });
    const signals: AbortSignal[] = [];
    const asked: unknown[] = [];
    const p = track(
      queue.add(
        (ctx) => {
          signals.push(ctx.signal);
          return work(scheduler, log, 'a', [
            { ms: 999, ok: true },
            { ms: 20, ok: true },
          ])(ctx);
        },
        { retryIf: (e) => asked.push(e) > 0 },
      ),
    );
    await scheduler.advance(1_000);
    expect(log).toEqual(['0 start a#1', '50 abort a#1 TimeoutError', '150 start a#2']);
    expect(asked.length).toBe(1);
    expect(asked[0]).toBeInstanceOf(TimeoutError);
    expect(asked[0]).toBe(signals[0]?.reason);
    expect(signals.length).toBe(2);
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1]?.aborted).toBe(false);
    expect(p.current).toEqual({ state: 'fulfilled', value: 'a' });
    expect(scheduler.pendingTimers).toBe(0);
  });

  test('timing out on the last attempt rejects with that attempt’s TimeoutError', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 30, retries: 1 });
    const signals: AbortSignal[] = [];
    const p = track(
      queue.add((ctx) => {
        signals.push(ctx.signal);
        return neverEnds();
      }),
    );
    await scheduler.advance(1_000);
    expect(signals.length).toBe(2);
    expect(p.current).toEqual({ state: 'rejected', error: signals[1]?.reason });
    expect(signals[1]?.reason).not.toBe(signals[0]?.reason);
  });

  test('per-job timeoutMs overrides the queue; Infinity schedules no timer', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 10, concurrency: 2 });
    const a = track(queue.add(() => neverEnds(), { timeoutMs: Number.POSITIVE_INFINITY }));
    expect(scheduler.pendingTimers).toBe(0);
    const b = track(queue.add(() => neverEnds(), { timeoutMs: 25 }));
    expect(scheduler.pendingTimers).toBe(1);
    await scheduler.advance(24);
    expect(b.current.state).toBe('pending');
    await scheduler.advance(1);
    expect((b.current as { error: TimeoutError }).error.timeoutMs).toBe(25);
    await scheduler.advance(10_000);
    expect(a.current.state).toBe('pending');
  });

  test('settling before the timeout clears the timer', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 100 });
    const gate = deferred<number>();
    const p = track(queue.add(() => gate.promise));
    expect(scheduler.pendingTimers).toBe(1);
    gate.resolve(1);
    await flush();
    expect(scheduler.pendingTimers).toBe(0);
    expect(p.current).toEqual({ state: 'fulfilled', value: 1 });
  });
});

// --- Cancellation

describe('cancellation', () => {
  test('an already-aborted signal: fn never runs, add returns a rejected promise', async () => {
    const { queue } = setup();
    const controller = new AbortController();
    controller.abort('early');
    let called = false;
    const p = track(
      queue.add(
        () => {
          called = true;
        },
        { signal: controller.signal },
      ),
    );
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 0 });
    await flush();
    expect(called).toBe(false);
    const error = (p.current as { error: unknown }).error;
    expect(error).toBeInstanceOf(CancelledError);
    expect((error as CancelledError).reason).toBe('early');
  });

  test('a queued job leaves the queue inside abort() and never runs', async () => {
    const { queue, log } = setup();
    const gate = deferred();
    track(queue.add(gated(log, 'a', gate.promise)));
    const controller = new AbortController();
    const b = track(queue.add(gated(log, 'b', Promise.resolve()), { signal: controller.signal }));
    track(queue.add(gated(log, 'c', Promise.resolve())));
    expect(queue.queued).toBe(2);
    controller.abort('nope');
    expect(queue.queued).toBe(1);
    gate.resolve();
    await flush();
    expect(log).toEqual(['a#1', 'c#1']);
    expect((b.current as { error: CancelledError }).error.reason).toBe('nope');
  });

  test('a delayed job: its retry timer is cleared and it never runs again', async () => {
    const { queue, scheduler } = setup({ retries: 3 });
    const controller = new AbortController();
    const startedAt: number[] = [];
    const p = track(
      queue.add(
        () => {
          startedAt.push(scheduler.now());
          throw new Error('x');
        },
        { signal: controller.signal },
      ),
    );
    await scheduler.advance(50);
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 1 });
    expect(scheduler.pendingTimers).toBe(1);
    const idle = track(queue.onIdle());
    controller.abort('stop');
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 0 });
    expect(scheduler.pendingTimers).toBe(0);
    await scheduler.advance(10_000);
    expect(startedAt).toEqual([0]);
    expect((p.current as { error: CancelledError }).error).toBeInstanceOf(CancelledError);
    expect(idle.current.state).toBe('fulfilled');
  });

  test('a running job: attempt aborted with the same reason, slot freed and next job started inside abort()', async () => {
    const { queue, log } = setup({ retries: 3 });
    const controller = new AbortController();
    const late = deferred<string>();
    const reason = new Error('user stop');
    let attemptSignal: AbortSignal | undefined;
    const a = track(
      queue.add(
        (ctx) => {
          attemptSignal = ctx.signal;
          ctx.signal.addEventListener('abort', () => log.push('a aborted'));
          return late.promise;
        },
        { signal: controller.signal },
      ),
    );
    track(queue.add(gated(log, 'b', neverEnds())));
    controller.abort(reason);
    expect(log).toEqual(['a aborted', 'b#1']);
    expect(attemptSignal?.reason).toBe(reason);
    expect(counts(queue)).toEqual({ queued: 0, running: 1, delayed: 0 });
    await flush();
    const error = (a.current as { error: CancelledError }).error;
    expect(error).toBeInstanceOf(CancelledError);
    expect(error.reason).toBe(reason);
    late.reject(new Error('late failure'));
    await flush();
    await flush();
    expect(a.current).toEqual({ state: 'rejected', error });
    expect(log).toEqual(['a aborted', 'b#1']);
    expect(queue.delayed).toBe(0);
  });

  test('cancelling a running attempt clears its timeout timer', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 100 });
    const controller = new AbortController();
    track(queue.add(() => neverEnds(), { signal: controller.signal }));
    expect(scheduler.pendingTimers).toBe(1);
    controller.abort();
    expect(scheduler.pendingTimers).toBe(0);
    expect(queue.running).toBe(0);
  });

  test('the default abort reason is passed through', async () => {
    const { queue } = setup();
    const controller = new AbortController();
    const p = track(queue.add(() => neverEnds(), { signal: controller.signal }));
    controller.abort();
    await flush();
    const error = (p.current as { error: CancelledError }).error;
    expect(error).toBeInstanceOf(CancelledError);
    expect(error.reason).toBe(controller.signal.reason);
    expect((error.reason as Error).name).toBe('AbortError');
  });

  test('aborting after the job is done changes nothing', async () => {
    const { queue } = setup();
    const controller = new AbortController();
    const p = track(queue.add(() => 'v', { signal: controller.signal }));
    await flush();
    controller.abort();
    await flush();
    expect(p.current).toEqual({ state: 'fulfilled', value: 'v' });
    expect(counts(queue)).toEqual({ queued: 0, running: 0, delayed: 0 });
  });

  test('a shared signal: dispatch skips a queued job whose signal is already aborted', async () => {
    const { queue, log } = setup();
    const controller = new AbortController();
    const a = track(queue.add(gated(log, 'a', neverEnds()), { signal: controller.signal }));
    const b = track(queue.add(gated(log, 'b', neverEnds()), { signal: controller.signal }));
    track(queue.add(gated(log, 'c', neverEnds())));
    controller.abort('all');
    expect(log).toEqual(['a#1', 'c#1']);
    expect(counts(queue)).toEqual({ queued: 0, running: 1, delayed: 0 });
    await flush();
    expect((a.current as { error: CancelledError }).error.reason).toBe('all');
    expect((b.current as { error: CancelledError }).error.reason).toBe('all');
  });

  test('clear cancels queued and delayed jobs, not running ones, and returns the count', async () => {
    const { queue, scheduler, log } = setup({ concurrency: 2, retries: 1 });
    const gate = deferred<string>();
    const running = track(queue.add(gated(log, 'run', gate.promise)));
    const failing = track(
      queue.add(() => {
        throw new Error('f');
      }),
    );
    const q1 = track(queue.add(gated(log, 'q1', neverEnds())));
    await flush();
    // 'failing' is delayed, q1 took its slot; add two more queued jobs.
    const q2 = track(queue.add(gated(log, 'q2', neverEnds())));
    const q3 = track(queue.add(gated(log, 'q3', neverEnds())));
    expect(counts(queue)).toEqual({ queued: 2, running: 2, delayed: 1 });
    expect(queue.clear('wipe')).toBe(3);
    expect(counts(queue)).toEqual({ queued: 0, running: 2, delayed: 0 });
    expect(scheduler.pendingTimers).toBe(0);
    await flush();
    for (const p of [failing, q2, q3]) expect((p.current as { error: CancelledError }).error.reason).toBe('wipe');
    expect(q1.current.state).toBe('pending');
    gate.resolve('done');
    await flush();
    expect(running.current).toEqual({ state: 'fulfilled', value: 'done' });
    expect(queue.clear()).toBe(0);
  });
});

// --- onIdle

describe('onIdle', () => {
  test('resolves at once when idle', async () => {
    const { queue } = setup();
    const idle = track(queue.onIdle());
    await flush();
    expect(idle.current.state).toBe('fulfilled');
  });

  test('waits for delayed jobs, resolves when the last one settles; every waiter resolves', async () => {
    const { queue, scheduler } = setup({ retries: 2 });
    track(
      queue.add(({ attempt }) => {
        if (attempt < 3) throw new Error('x');
        return 'ok';
      }),
    );
    const first = track(queue.onIdle());
    const second = track(queue.onIdle());
    await scheduler.advance(299);
    expect(first.current.state).toBe('pending');
    await scheduler.advance(1);
    expect(first.current.state).toBe('fulfilled');
    expect(second.current.state).toBe('fulfilled');
  });

  test('a paused queue with queued jobs is not idle', async () => {
    const { queue, scheduler } = setup();
    queue.pause();
    track(queue.add(() => 1));
    const idle = track(queue.onIdle());
    await scheduler.advance(1_000);
    expect(idle.current.state).toBe('pending');
    queue.resume();
    await flush();
    expect(idle.current.state).toBe('fulfilled');
  });

  test('cancelling the last queued job makes the queue idle', async () => {
    const { queue } = setup();
    queue.pause();
    const controller = new AbortController();
    track(queue.add(() => 1, { signal: controller.signal }));
    const idle = track(queue.onIdle());
    controller.abort();
    await flush();
    expect(idle.current.state).toBe('fulfilled');
  });

  test('abandoned attempts do not count: idle at the timeout even if fn never settles', async () => {
    const { queue, scheduler } = setup({ timeoutMs: 40 });
    track(queue.add(() => neverEnds()));
    const idle = track(queue.onIdle());
    await scheduler.advance(39);
    expect(idle.current.state).toBe('pending');
    await scheduler.advance(1);
    expect(idle.current.state).toBe('fulfilled');
  });

  test('a cancelled running job does not keep the queue busy', async () => {
    const { queue } = setup();
    const controller = new AbortController();
    track(queue.add(() => neverEnds(), { signal: controller.signal }));
    const idle = track(queue.onIdle());
    controller.abort();
    await flush();
    expect(idle.current.state).toBe('fulfilled');
  });

  test('a promise taken while idle does not wait for later work; one taken while busy does', async () => {
    const { queue } = setup();
    const before = track(queue.onIdle());
    const gate = deferred();
    track(queue.add(() => gate.promise));
    const during = track(queue.onIdle());
    await flush();
    expect(before.current.state).toBe('fulfilled');
    expect(during.current.state).toBe('pending');
    gate.resolve();
    await flush();
    expect(during.current.state).toBe('fulfilled');
  });
});

// --- Everything together

test('a mixed trace: priorities, retries with capped backoff, a timeout, a cancellation', async () => {
  const scheduler = new FakeScheduler();
  const queue = new JobQueue({ concurrency: 2, scheduler, backoff: { initialMs: 100, factor: 2, maxMs: 250 } });
  const log: string[] = [];
  const stopF = new AbortController();
  const w = (name: string, plan: Step[]) => work(scheduler, log, name, plan);
  const ok = (ms: number): Step => ({ ms, ok: true });
  const fail = (ms: number): Step => ({ ms, ok: false });
  const results = {
    a: track(queue.add(w('A', [fail(50), fail(50), ok(50)]), { retries: 2 })),
    b: track(queue.add(w('B', [ok(120)]))),
    c: track(queue.add(w('C', [ok(100), ok(30)]), { priority: 1, timeoutMs: 80, retries: 1 })),
    d: track(queue.add(w('D', [ok(40)]))),
    e: track(queue.add(w('E', [ok(10)]), { priority: -1 })),
    f: track(queue.add(w('F', [ok(1000)]), { signal: stopF.signal })),
  };
  const idle = track(queue.onIdle());
  await scheduler.advance(300);
  stopF.abort('stop');
  await scheduler.advance(159);
  expect(idle.current.state).toBe('pending');
  await scheduler.advance(1);
  expect(idle.current.state).toBe('fulfilled');
  expect(log).toEqual([
    '0 start A#1',
    '0 start B#1',
    '50 start C#1',
    '120 start D#1',
    '130 abort C#1 TimeoutError',
    '130 start F#1',
    '160 start A#2',
    '210 start E#1',
    '230 start C#2',
    '300 abort F#1 stop',
    '410 start A#3',
  ]);
  expect(results.a.current).toEqual({ state: 'fulfilled', value: 'A' });
  expect(results.c.current).toEqual({ state: 'fulfilled', value: 'C' });
  expect(results.e.current).toEqual({ state: 'fulfilled', value: 'E' });
  expect((results.f.current as { error: CancelledError }).error.reason).toBe('stop');
  expect(scheduler.pendingTimers).toBe(0);
});
