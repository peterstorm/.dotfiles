import { expect, test } from 'bun:test';
import { JobQueue } from './queue.ts';
import { deferred, FakeScheduler, flush } from './testing.ts';

test('runs up to the concurrency limit, then the next job when a slot frees', async () => {
  const scheduler = new FakeScheduler();
  const queue = new JobQueue({ concurrency: 2, scheduler });
  const started: string[] = [];
  const gates = { a: deferred<string>(), b: deferred<string>(), c: deferred<string>() };
  const results = (['a', 'b', 'c'] as const).map((name) =>
    queue.add(() => {
      started.push(name);
      return gates[name].promise;
    }),
  );
  expect(started).toEqual(['a', 'b']);
  expect([queue.running, queue.queued]).toEqual([2, 1]);
  gates.a.resolve('A');
  await flush();
  expect(started).toEqual(['a', 'b', 'c']);
  gates.b.resolve('B');
  gates.c.resolve('C');
  expect(await Promise.all(results)).toEqual(['A', 'B', 'C']);
});

test('higher priority starts first', async () => {
  const scheduler = new FakeScheduler();
  const queue = new JobQueue({ concurrency: 1, scheduler });
  const started: string[] = [];
  const gate = deferred();
  const job = (name: string) => () => {
    started.push(name);
    return gate.promise;
  };
  void queue.add(job('first'));
  void queue.add(job('low'), { priority: -1 });
  void queue.add(job('high'), { priority: 5 });
  gate.resolve();
  await queue.onIdle();
  expect(started).toEqual(['first', 'high', 'low']);
});

test('retries with exponential backoff on the scheduler', async () => {
  const scheduler = new FakeScheduler();
  const queue = new JobQueue({ concurrency: 1, scheduler, retries: 2 });
  const startedAt: number[] = [];
  const result = queue.add(({ attempt }) => {
    startedAt.push(scheduler.now());
    if (attempt < 3) throw new Error(`fail ${attempt}`);
    return 'ok';
  });
  await flush();
  expect(queue.delayed).toBe(1);
  await scheduler.advance(1_000);
  expect(await result).toBe('ok');
  expect(startedAt).toEqual([0, 100, 300]);
});
