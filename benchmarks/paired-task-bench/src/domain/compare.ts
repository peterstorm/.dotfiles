// The paired comparison of two arms over the same tasks and repetitions. The arms run
// in separate sessions (each needs both GPUs), so a pair is (task, rep): every record
// of arm A meets the record of arm B with the same task and repetition.
import { assertNever, err, ok, type Result } from '../../../shared/result.ts';
import { type ArmName, type ArmSettings, episodeKey, type RunRecord, sameSettings, type TaskId } from './model.ts';
import { type DifferenceEstimate, mcnemarExact, mean, pairedDifference, pairedRatio, type Interval, type RatioEstimate, wilson } from './stats.ts';

// What a check's output says about the hidden tests. `bun test` ends with " N pass" and
// " M fail" lines; a tail without them (the check crashed or was killed first) is
// uncounted and scores no test.
export type CheckCount = Readonly<{ kind: 'counted'; pass: number; fail: number }> | Readonly<{ kind: 'uncounted' }>;

const lastCount = (tail: string, word: 'pass' | 'fail'): number | null => {
  const last = [...tail.matchAll(new RegExp(`^\\s*(\\d+) ${word}\\s*$`, 'gm'))].at(-1)?.[1];
  return last === undefined ? null : Number(last);
};

export const parseCheckCount = (tail: string): CheckCount => {
  const pass = lastCount(tail, 'pass');
  const fail = lastCount(tail, 'fail');
  return pass === null || fail === null ? { kind: 'uncounted' } : { kind: 'counted', pass, fail };
};

const testsPassed = (c: CheckCount): number => (c.kind === 'counted' ? c.pass : 0);
const testsRun = (c: CheckCount): number => (c.kind === 'counted' ? c.pass + c.fail : 0);

export type PairedRun = Readonly<{ task: TaskId; rep: number; a: RunRecord; b: RunRecord }>;

export type CompareError =
  | { kind: 'no-records'; arm: ArmName }
  | { kind: 'duplicate'; arm: ArmName; task: TaskId; rep: number }
  | { kind: 'mixed-settings'; arm: ArmName; settings: readonly ArmSettings[] }
  | { kind: 'task-changed'; task: TaskId; rep: number };

const indexArm = (records: readonly RunRecord[], arm: ArmName): Result<ReadonlyMap<string, RunRecord>, CompareError> => {
  const own = records.filter((r) => r.arm === arm);
  const [first, ...rest] = own;
  if (first === undefined) return err({ kind: 'no-records', arm });
  const other = rest.find((r) => !sameSettings(r.settings, first.settings));
  if (other !== undefined) return err({ kind: 'mixed-settings', arm, settings: [first.settings, other.settings] });
  const byKey = new Map<string, RunRecord>();
  for (const r of own) {
    const k = episodeKey(r.task, r.rep);
    if (byKey.has(k)) return err({ kind: 'duplicate', arm, task: r.task, rep: r.rep });
    byKey.set(k, r);
  }
  return ok(byKey);
};

export type Pairing = Readonly<{ pairs: readonly PairedRun[]; unpairedA: number; unpairedB: number }>;

// pairRuns: arm A's and arm B's records joined on (task, rep), sorted by task then rep,
// with how many records of each arm found no partner. Refuses a duplicate (an arm ran a
// pair twice), an arm whose runs asked in different ways, and a pair whose two runs saw
// different versions of the task.
export const pairRuns = (records: readonly RunRecord[], armA: ArmName, armB: ArmName): Result<Pairing, CompareError> => {
  const a = indexArm(records, armA);
  if (!a.ok) return a;
  const b = indexArm(records, armB);
  if (!b.ok) return b;
  const pairs: PairedRun[] = [];
  for (const [k, ra] of a.value) {
    const rb = b.value.get(k);
    if (rb === undefined) continue;
    if (rb.taskDigest !== ra.taskDigest) return err({ kind: 'task-changed', task: ra.task, rep: ra.rep });
    pairs.push({ task: ra.task, rep: ra.rep, a: ra, b: rb });
  }
  pairs.sort((x, y) => (x.task === y.task ? x.rep - y.rep : x.task < y.task ? -1 : 1));
  return ok({ pairs, unpairedA: a.value.size - pairs.length, unpairedB: b.value.size - pairs.length });
};

export type ArmSummary = Readonly<{
  arm: ArmName;
  settings: ArmSettings | null;
  passed: number;
  runs: number;
  passRate: Readonly<Interval & { point: number }>;
  meanWallS: number;
  meanCompletionTokens: number;
  meanSteps: number;
  brokenToolCalls: number;
  // Completion tokens spent per passing run: the cost of one success. null with no pass.
  completionTokensPerPass: number | null;
  ends: Readonly<Record<string, number>>;
}>;

// Partial credit on one task: its number of hidden tests (the most any of its paired runs
// completed; a test file that fails to load counts as one failure, so a single run can
// undercount) and each arm's mean share of them over the repetitions.
export type TaskCredit = Readonly<{ tests: number; a: number; b: number }>;

export type TaskRow = Readonly<{
  task: TaskId;
  reps: number;
  passA: number;
  passB: number;
  wallMsA: number;
  wallMsB: number;
  tokensA: number;
  tokensB: number;
  // null when no run of the task reported a test count.
  credit: TaskCredit | null;
}>;

// Partial credit over tasks: each arm's mean share of hidden tests passed (tasks weigh
// equally), B minus A with its interval and sign-flip p-value, and how many runs left no
// count (scored 0).
export type PartialCredit = Readonly<{
  a: number;
  b: number;
  difference: DifferenceEstimate;
  uncountedA: number;
  uncountedB: number;
}>;

export type Comparison = Readonly<{
  a: ArmSummary;
  b: ArmSummary;
  pairs: number;
  unpairedA: number;
  unpairedB: number;
  // Pairs only A passed, only B passed, and the exact McNemar p-value of the difference.
  onlyAPassed: number;
  onlyBPassed: number;
  mcnemarP: number;
  // How many times B's per-task mean is A's (geometric mean over tasks, bootstrap CI).
  wallRatio: RatioEstimate | null;
  completionTokenRatio: RatioEstimate | null;
  // The same ratios over tasks both arms passed in every repetition: cost at equal outcome.
  wallRatioBothPassed: RatioEstimate | null;
  completionTokenRatioBothPassed: RatioEstimate | null;
  // null when no task reported a test count.
  partialCredit: PartialCredit | null;
  tasks: readonly TaskRow[];
}>;

const summarise = (arm: ArmName, runs: readonly RunRecord[]): ArmSummary => {
  const passed = runs.filter((r) => r.passed).length;
  const ends: Record<string, number> = {};
  for (const r of runs) ends[r.end.kind] = (ends[r.end.kind] ?? 0) + 1;
  const tokens = runs.reduce((s, r) => s + r.tally.completionTokens, 0);
  return {
    arm,
    settings: runs[0]?.settings ?? null,
    passed,
    runs: runs.length,
    passRate: { point: runs.length === 0 ? Number.NaN : passed / runs.length, ...wilson(passed, runs.length) },
    meanWallS: mean(runs.map((r) => r.wallMs / 1000)),
    meanCompletionTokens: mean(runs.map((r) => r.tally.completionTokens)),
    meanSteps: mean(runs.map((r) => r.tally.steps)),
    brokenToolCalls: runs.reduce((s, r) => s + r.tally.brokenToolCalls, 0),
    completionTokensPerPass: passed === 0 ? null : tokens / passed,
    ends,
  };
};

const taskCredit = (ps: readonly PairedRun[]): TaskCredit | null => {
  const counts = ps.map((p) => ({ a: parseCheckCount(p.a.checkTail), b: parseCheckCount(p.b.checkTail) }));
  const tests = Math.max(0, ...counts.flatMap((c) => [testsRun(c.a), testsRun(c.b)]));
  if (tests === 0) return null;
  return { tests, a: mean(counts.map((c) => testsPassed(c.a) / tests)), b: mean(counts.map((c) => testsPassed(c.b) / tests)) };
};

const taskRows = (pairs: readonly PairedRun[]): TaskRow[] => {
  const byTask = new Map<TaskId, PairedRun[]>();
  for (const p of pairs) byTask.set(p.task, [...(byTask.get(p.task) ?? []), p]);
  return [...byTask.entries()].map(([task, ps]) => ({
    task,
    reps: ps.length,
    passA: ps.filter((p) => p.a.passed).length,
    passB: ps.filter((p) => p.b.passed).length,
    wallMsA: mean(ps.map((p) => p.a.wallMs)),
    wallMsB: mean(ps.map((p) => p.b.wallMs)),
    tokensA: mean(ps.map((p) => p.a.tally.completionTokens)),
    tokensB: mean(ps.map((p) => p.b.tally.completionTokens)),
    credit: taskCredit(ps),
  }));
};

const partialCredit = (pairs: readonly PairedRun[], tasks: readonly TaskRow[], random: () => number): PartialCredit | null => {
  const credits = tasks.flatMap((t) => (t.credit === null ? [] : [t.credit]));
  const difference = pairedDifference(credits, random);
  if (difference === null) return null;
  const uncounted = (side: 'a' | 'b') => pairs.filter((p) => parseCheckCount(p[side].checkTail).kind === 'uncounted').length;
  return { a: mean(credits.map((c) => c.a)), b: mean(credits.map((c) => c.b)), difference, uncountedA: uncounted('a'), uncountedB: uncounted('b') };
};

// compare: the paired comparison. The bootstrap draws from RANDOM; seed it for a
// reproducible report.
export const compare = (
  records: readonly RunRecord[],
  armA: ArmName,
  armB: ArmName,
  random: () => number,
): Result<Comparison, CompareError> => {
  const paired = pairRuns(records, armA, armB);
  if (!paired.ok) return paired;
  const { pairs, unpairedA, unpairedB } = paired.value;
  const tasks = taskRows(pairs);
  const always = tasks.filter((t) => t.passA === t.reps && t.passB === t.reps);
  const onlyAPassed = pairs.filter((p) => p.a.passed && !p.b.passed).length;
  const onlyBPassed = pairs.filter((p) => !p.a.passed && p.b.passed).length;
  return ok({
    a: summarise(armA, pairs.map((p) => p.a)),
    b: summarise(armB, pairs.map((p) => p.b)),
    pairs: pairs.length,
    unpairedA,
    unpairedB,
    onlyAPassed,
    onlyBPassed,
    mcnemarP: mcnemarExact(onlyAPassed, onlyBPassed),
    wallRatio: pairedRatio(tasks.map((t) => ({ a: t.wallMsA, b: t.wallMsB })), random),
    completionTokenRatio: pairedRatio(tasks.map((t) => ({ a: t.tokensA, b: t.tokensB })), random),
    wallRatioBothPassed: pairedRatio(always.map((t) => ({ a: t.wallMsA, b: t.wallMsB })), random),
    completionTokenRatioBothPassed: pairedRatio(always.map((t) => ({ a: t.tokensA, b: t.tokensB })), random),
    // Drawn last, so the ratios' intervals stay what they were before partial credit.
    partialCredit: partialCredit(pairs, tasks, random),
    tasks,
  });
};

export const describeCompareError = (e: CompareError): string => {
  switch (e.kind) {
    case 'no-records':
      return `no records for arm '${e.arm}'`;
    case 'duplicate':
      return `arm '${e.arm}' has two records for task ${e.task} rep ${e.rep}`;
    case 'mixed-settings':
      return `arm '${e.arm}' ran with different settings (${e.settings.map((s) => JSON.stringify(s)).join(' vs ')}); give each its own arm name`;
    case 'task-changed':
      return `task ${e.task} rep ${e.rep} changed between the two arms' runs; re-run both arms on one version`;
    default:
      return assertNever(e);
  }
};
