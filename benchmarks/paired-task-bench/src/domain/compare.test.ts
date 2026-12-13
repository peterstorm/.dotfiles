// The comparison's statistics and pairing rules.
import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { compare, pairRuns } from './compare.ts';
import { type ArmName, type ArmSettings, emptyTally, RUN_SCHEMA, type RunRecord, type Task, type TaskId } from './model.ts';
import { pendingEpisodes } from './plan.ts';
import { renderReport } from './report.ts';
import { mcnemarExact, mulberry32, pairedRatio, wilson } from './stats.ts';

const A = 'native' as ArmName;
const B = 'trellis' as ArmName;
const settings = (model: string): ArmSettings => ({ model, temperature: 1, topP: 1, extraBody: '{}' });
const DIGEST = 'd'.repeat(64);

const run = (arm: ArmName, task: string, rep: number, passed: boolean, wallMs: number, tokens: number, over: Partial<RunRecord> = {}): RunRecord => ({
  schema: RUN_SCHEMA,
  arm,
  settings: settings(arm === A ? 'deepseek-v4.1-flash-native' : 'deepseek-v4.1-flash-trellismx-tp2'),
  task: task as TaskId,
  taskDigest: DIGEST,
  rep,
  startedAt: '2026-12-13T00:00:00.000Z',
  end: { kind: 'finished' },
  passed,
  checkExit: passed ? 0 : 1,
  checkTail: '',
  tally: { ...emptyTally, steps: 4, completionTokens: tokens },
  wallMs,
  ...over,
});

describe('stats', () => {
  test('wilson matches known values', () => {
    const w = wilson(8, 10);
    expect(w.lo).toBeCloseTo(0.4902, 3);
    expect(w.hi).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 });
    fc.assert(
      fc.property(fc.nat(200), fc.nat(200), (k, extra) => {
        const n = k + extra;
        fc.pre(n > 0);
        const { lo, hi } = wilson(k, n);
        expect(lo).toBeLessThanOrEqual(k / n + 1e-12);
        expect(hi).toBeGreaterThanOrEqual(k / n - 1e-12);
        expect(lo).toBeGreaterThanOrEqual(0);
        expect(hi).toBeLessThanOrEqual(1);
      }),
    );
  });
  test('exact McNemar matches the binomial test', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(5, 0)).toBeCloseTo(0.0625, 10);
    expect(mcnemarExact(10, 2)).toBeCloseTo(0.0386, 4);
    expect(mcnemarExact(3, 3)).toBe(1);
    fc.assert(fc.property(fc.nat(60), fc.nat(60), (b, c) => expect(mcnemarExact(b, c)).toBeCloseTo(mcnemarExact(c, b), 12)));
  });
  test('mulberry32 is reproducible and uniform enough', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const xs = Array.from({ length: 10_000 }, () => a());
    expect(xs.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((s, x) => s + x, 0) / xs.length).toBeCloseTo(0.5, 1);
  });
  test('pairedRatio is exact for a constant ratio and inverts when arms swap', () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 1, max: 1e5, noNaN: true }), { minLength: 1, maxLength: 12 }), fc.double({ min: 0.1, max: 10, noNaN: true }), (as, k) => {
        const r = pairedRatio(as.map((a) => ({ a, b: a * k })), mulberry32(1), 200);
        expect(r?.ratio).toBeCloseTo(k, 6);
        expect(r?.ci.lo).toBeCloseTo(k, 6);
        expect(r?.ci.hi).toBeCloseTo(k, 6);
      }),
    );
    const pairs = [{ a: 10, b: 20 }, { a: 5, b: 4 }, { a: 7, b: 21 }];
    const forward = pairedRatio(pairs, mulberry32(3));
    const back = pairedRatio(pairs.map(({ a, b }) => ({ a: b, b: a })), mulberry32(3));
    expect((forward?.ratio ?? 0) * (back?.ratio ?? 0)).toBeCloseTo(1, 10);
    expect(pairedRatio([{ a: 0, b: 1 }], mulberry32(1))).toBeNull();
  });
});

describe('pairing', () => {
  test('pairs on (task, rep) and counts the unpaired', () => {
    const records = [run(A, 't1', 0, true, 10, 1), run(A, 't1', 1, true, 10, 1), run(B, 't1', 0, false, 20, 2), run(B, 't2', 0, true, 5, 1)];
    const paired = pairRuns(records, A, B);
    expect(paired.ok && paired.value.pairs.map((p) => `${p.task}/${p.rep}`)).toEqual(['t1/0']);
    expect(paired.ok && [paired.value.unpairedA, paired.value.unpairedB]).toEqual([1, 1]);
  });
  test('refuses duplicates, mixed settings, changed tasks and missing arms', () => {
    const kind = (records: RunRecord[]) => {
      const r = pairRuns(records, A, B);
      return r.ok ? 'ok' : r.error.kind;
    };
    expect(kind([run(A, 't', 0, true, 1, 1), run(A, 't', 0, true, 1, 1), run(B, 't', 0, true, 1, 1)])).toBe('duplicate');
    expect(kind([run(A, 't', 0, true, 1, 1), run(A, 'u', 0, true, 1, 1, { settings: settings('other') }), run(B, 't', 0, true, 1, 1)])).toBe(
      'mixed-settings',
    );
    expect(kind([run(A, 't', 0, true, 1, 1), run(B, 't', 0, true, 1, 1, { taskDigest: 'e'.repeat(64) })])).toBe('task-changed');
    expect(kind([run(A, 't', 0, true, 1, 1)])).toBe('no-records');
  });
});

describe('compare', () => {
  const records = [
    // t1: both always pass; B twice as slow, 1.5x the tokens.
    run(A, 't1', 0, true, 10_000, 1_000), run(B, 't1', 0, true, 20_000, 1_500),
    run(A, 't1', 1, true, 10_000, 1_000), run(B, 't1', 1, true, 20_000, 1_500),
    // t2: only A passes rep 0; both pass rep 1.
    run(A, 't2', 0, true, 30_000, 4_000), run(B, 't2', 0, false, 60_000, 6_000),
    run(A, 't2', 1, true, 30_000, 4_000), run(B, 't2', 1, true, 60_000, 6_000),
  ];
  const c = compare(records, A, B, mulberry32(1));
  test('outcome counts and McNemar', () => {
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect([c.value.onlyAPassed, c.value.onlyBPassed]).toEqual([1, 0]);
    expect(c.value.mcnemarP).toBe(1);
    expect(c.value.a.passed).toBe(4);
    expect(c.value.b.passed).toBe(3);
    expect(c.value.b.completionTokensPerPass).toBeCloseTo(15_000 / 3, 6);
  });
  test('cost ratios over all tasks and over tasks both always passed', () => {
    if (!c.ok) throw new Error('compare failed');
    expect(c.value.wallRatio?.ratio).toBeCloseTo(2, 10);
    expect(c.value.completionTokenRatio?.ratio).toBeCloseTo(1.5, 10);
    expect(c.value.wallRatioBothPassed?.pairs).toBe(1);
    expect(c.value.tasks.map((t): unknown[] => [t.task, t.passA, t.passB])).toEqual([
      ['t1', 2, 2],
      ['t2', 2, 1],
    ]);
  });
  test('the report names both arms, the models and the ratios', () => {
    if (!c.ok) throw new Error('compare failed');
    const md = renderReport(c.value);
    expect(md).toContain('# Paired task bench: native vs trellis');
    expect(md).toContain('`deepseek-v4.1-flash-trellismx-tp2`');
    expect(md).toContain('wall-clock per task: 2.00×');
    expect(md).toContain('| t2 | 2 | 2 | 1 |');
    expect(md).toContain('Exact McNemar p = 1.000');
  });
  test('is reproducible for a seed', () => {
    const again = compare(records, A, B, mulberry32(1));
    expect(again).toEqual(c);
  });
});

describe('pendingEpisodes', () => {
  const task = (id: string, digest = DIGEST): Task => ({
    id: id as TaskId,
    digest,
    title: id,
    maxSteps: 5,
    maxCompletionTokens: 2_000,
    timeoutSeconds: 60,
    check: ['true'],
    prompt: 'x',
  });
  const tasks = [task('t1'), task('t2')];
  const own = settings('deepseek-v4.1-flash-native');
  test('interleaves reps and skips what is recorded', () => {
    const pending = pendingEpisodes(tasks, 2, A, own, [run(A, 't1', 0, true, 1, 1), run(B, 't2', 0, true, 1, 1)]);
    expect(pending.ok && pending.value.map((e) => `${e.task.id}/${e.rep}`)).toEqual(['t2/0', 't1/1', 't2/1']);
  });
  test('is idempotent: once everything is recorded nothing is pending', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), (reps) => {
        const all = pendingEpisodes(tasks, reps, A, own, []);
        if (!all.ok) throw new Error('plan failed');
        const recorded = all.value.map((e) => run(A, e.task.id, e.rep, true, 1, 1));
        expect(pendingEpisodes(tasks, reps, A, own, recorded)).toEqual({ ok: true, value: [] });
      }),
    );
  });
  test('refuses new settings or a changed task under an old arm name', () => {
    const recorded = [run(A, 't1', 0, true, 1, 1)];
    const changed = pendingEpisodes(tasks, 1, A, settings('other'), recorded);
    expect(changed.ok ? 'ok' : changed.error.kind).toBe('settings-changed');
    const edited = pendingEpisodes([task('t1', 'f'.repeat(64))], 1, A, own, recorded);
    expect(edited.ok ? 'ok' : edited.error.kind).toBe('task-changed');
  });
});
