// The comparison's statistics and pairing rules.
import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { compare, pairRuns, parseCheckCount } from './compare.ts';
import { type ArmName, type ArmSettings, emptyTally, RUN_SCHEMA, type RunRecord, type Task, type TaskId } from './model.ts';
import { pendingEpisodes } from './plan.ts';
import { renderReport } from './report.ts';
import { mcnemarExact, mulberry32, pairedDifference, pairedRatio, wilson } from './stats.ts';

// The end of a `bun test` run's output, as a check's tail holds it.
const bunTail = (pass: number, fail: number): string =>
  `bun test v1.4.4 (38afee6c8)\n\n__hidden__/x.hidden.test.ts:\n(pass) one case [0.12ms]\n\n ${pass} pass\n ${fail} fail\n 40 expect() calls\nRan ${pass + fail} tests across 1 file. [31.00ms]\n`;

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
  test('pairedDifference is exact for a constant difference and negates when arms swap', () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 10 }), fc.double({ min: -0.5, max: 0.5, noNaN: true }), (as, k) => {
        const d = pairedDifference(as.map((a) => ({ a, b: a + k })), mulberry32(1), 200);
        expect(d?.difference).toBeCloseTo(k, 9);
        expect(d?.ci.lo).toBeCloseTo(k, 9);
        expect(d?.ci.hi).toBeCloseTo(k, 9);
      }),
    );
    fc.assert(
      fc.property(fc.array(fc.record({ a: fc.double({ min: 0, max: 1, noNaN: true }), b: fc.double({ min: 0, max: 1, noNaN: true }) }), { minLength: 1, maxLength: 10 }), (pairs) => {
        const forward = pairedDifference(pairs, mulberry32(2), 50);
        const back = pairedDifference(pairs.map(({ a, b }) => ({ a: b, b: a })), mulberry32(2), 50);
        expect((forward?.difference ?? 0) + (back?.difference ?? 0)).toBeCloseTo(0, 9);
        expect(forward?.p).toBe(back?.p as number);
        expect(forward?.p).toBeGreaterThan(0);
        expect(forward?.p).toBeLessThanOrEqual(1);
      }),
    );
    expect(pairedDifference([], mulberry32(1))).toBeNull();
  });
  test('the sign-flip p-value is exact for small samples and sampled for large ones', () => {
    const same = (n: number, d: number) => Array.from({ length: n }, () => ({ a: 0.5, b: 0.5 + d }));
    expect(pairedDifference(same(4, 0), mulberry32(1))?.p).toBe(1);
    // Five equal gains: only "all +" and "all −" are as extreme, 2 of 32 assignments.
    expect(pairedDifference(same(5, 0.1), mulberry32(1))?.p).toBeCloseTo(2 / 32, 12);
    // Gains of 0.1, 0.2, 0.3: |sum| >= 0.6 only for all + and all −, 2 of 8.
    expect(pairedDifference([{ a: 0, b: 0.1 }, { a: 0, b: 0.2 }, { a: 0, b: 0.3 }], mulberry32(1))?.p).toBeCloseTo(2 / 8, 12);
    // 24 equal gains: 2 in 2^24 exactly; the sample of 100,000 sees none, so (0 + 1) / 100,001.
    expect(pairedDifference(same(24, 0.1), mulberry32(1))?.p).toBeCloseTo(1 / 100_001, 12);
  });
});

describe('parseCheckCount', () => {
  test('reads the pass and fail lines a bun test run ends with', () => {
    expect(parseCheckCount(bunTail(54, 0))).toEqual({ kind: 'counted', pass: 54, fail: 0 });
    expect(parseCheckCount(bunTail(15, 3))).toEqual({ kind: 'counted', pass: 15, fail: 3 });
    fc.assert(fc.property(fc.nat(5000), fc.nat(5000), (pass, fail) => expect(parseCheckCount(bunTail(pass, fail))).toEqual({ kind: 'counted', pass, fail })));
  });
  test('a tail without both lines is uncounted, and the last summary wins', () => {
    expect(parseCheckCount('')).toEqual({ kind: 'uncounted' });
    expect(parseCheckCount('error: Cannot find module\n 3 pass\n')).toEqual({ kind: 'uncounted' });
    expect(parseCheckCount('(pass) 5 pass cases [1ms]\n(fail) 2 fail cases\n')).toEqual({ kind: 'uncounted' });
    expect(parseCheckCount(`${bunTail(1, 9)}${bunTail(7, 3)}`)).toEqual({ kind: 'counted', pass: 7, fail: 3 });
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
  test('without test counts there is no partial credit, and the report says so', () => {
    if (!c.ok) throw new Error('compare failed');
    expect(c.value.partialCredit).toBeNull();
    expect(c.value.tasks.map((t) => t.credit)).toEqual([null, null]);
    expect(renderReport(c.value)).toContain('**Hidden tests passed.** No run reported a test count.');
  });
});

describe('partial credit', () => {
  const tail = (checkTail: string) => ({ checkTail });
  const records = [
    // t1, 18 tests: A passes both reps; B passes 15 then all 18.
    run(A, 't1', 0, true, 10_000, 1_000, tail(bunTail(18, 0))), run(B, 't1', 0, false, 30_000, 2_500, tail(bunTail(15, 3))),
    run(A, 't1', 1, true, 12_000, 1_100, tail(bunTail(18, 0))), run(B, 't1', 1, true, 25_000, 2_000, tail(bunTail(18, 0))),
    // t2, 10 tests: A's hidden file failed to load (bun counts one failure), B passed 8.
    run(A, 't2', 0, false, 40_000, 4_000, tail(bunTail(0, 1))), run(B, 't2', 0, false, 20_000, 3_000, tail(bunTail(8, 2))),
    // t3, 4 tests: A's check left no summary (scored 0), B passed all 4.
    run(A, 't3', 0, false, 5_000, 900, tail('Killed\n')), run(B, 't3', 0, true, 9_000, 1_700, tail(bunTail(4, 0))),
  ];
  const c = compare(records, A, B, mulberry32(1));
  test('each task scores against the most tests any of its runs completed', () => {
    if (!c.ok) throw new Error('compare failed');
    expect(c.value.tasks.map((t): unknown[] => [t.task, t.credit?.tests, t.credit?.a, t.credit?.b])).toEqual([
      ['t1', 18, 1, (15 / 18 + 1) / 2],
      ['t2', 10, 0, 0.8],
      ['t3', 4, 0, 1],
    ]);
  });
  test('tasks weigh equally; B minus A with its exact sign-flip p', () => {
    if (!c.ok) throw new Error('compare failed');
    const credit = c.value.partialCredit;
    expect(credit?.a).toBeCloseTo(1 / 3, 12);
    expect(credit?.b).toBeCloseTo((11 / 12 + 0.8 + 1) / 3, 12);
    expect(credit?.difference.difference).toBeCloseTo((11 / 12 - 1 + 0.8 + 1) / 3, 12);
    // Differences -1/12, 0.8 and 1: |sum| >= 1.7167 for + + +, − + +, + − −, − − −: 4 of 8.
    expect(credit?.difference.p).toBeCloseTo(0.5, 12);
    expect([credit?.uncountedA, credit?.uncountedB]).toEqual([1, 0]);
  });
  test('the report gives the shares, the difference and each task’s tests', () => {
    if (!c.ok) throw new Error('compare failed');
    const md = renderReport(c.value);
    expect(md).toContain('native 33%, trellis 91%; trellis minus native: +57.2 points');
    expect(md).toContain('exact sign-flip p = 0.500. Runs with no test count, scored 0: 1 of native, 0 of trellis.');
    expect(md).toContain('| t1 | 2 | 2 | 1 | 18 | 100% | 92% |');
  });
  test('adding partial credit leaves the cost ratios’ intervals as they were', () => {
    // Ten tasks, so a ratio's interval depends on the draws (with three, its ends are
    // always the extreme ratios) and drawing partial credit first would move it.
    const many = Array.from({ length: 10 }, (_, i) => [
      run(A, `t${i}`, 0, true, 10_000 + 1_000 * i, 1_000 + 37 * i, tail(bunTail(10, 0))),
      run(B, `t${i}`, 0, i % 3 !== 0, 9_000 + 2_300 * ((i * 7) % 10), 1_200 + 53 * ((i * 3) % 10), tail(bunTail(10 - (i % 4), i % 4))),
    ]).flat();
    const counted = compare(many, A, B, mulberry32(9));
    const bare = compare(many.map((r) => ({ ...r, checkTail: '' })), A, B, mulberry32(9));
    if (!counted.ok || !bare.ok) throw new Error('compare failed');
    expect(counted.value.partialCredit).not.toBeNull();
    expect(counted.value.wallRatio).toEqual(bare.value.wallRatio);
    expect(counted.value.completionTokenRatio).toEqual(bare.value.completionTokenRatio);
    expect(counted.value.wallRatioBothPassed).toEqual(bare.value.wallRatioBothPassed);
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
