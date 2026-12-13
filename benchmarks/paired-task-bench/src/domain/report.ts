// The comparison as Markdown. Pure: the CLI writes it.
import type { ArmSummary, Comparison, PartialCredit } from './compare.ts';
import type { RatioEstimate } from './stats.ts';

const pct = (x: number): string => (Number.isNaN(x) ? '–' : `${(x * 100).toFixed(0)}%`);
const fixed = (x: number, digits = 0): string => (Number.isNaN(x) ? '–' : x.toFixed(digits));

const describeRatio = (r: RatioEstimate | null): string =>
  r === null ? '–' : `${r.ratio.toFixed(2)}× (95% CI ${r.ci.lo.toFixed(2)}–${r.ci.hi.toFixed(2)}, ${r.pairs} tasks)`;

const describeEnds = (ends: Readonly<Record<string, number>>): string =>
  Object.entries(ends)
    .sort(([x], [y]) => (x < y ? -1 : 1))
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');

const tableRow = (cells: ReadonlyArray<string | number>): string => `| ${cells.join(' | ')} |`;

const points = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;

const describeCredit = (c: Comparison, credit: PartialCredit | null): string => {
  if (credit === null) return '**Hidden tests passed.** No run reported a test count.';
  const d = credit.difference;
  const uncounted =
    credit.uncountedA + credit.uncountedB > 0
      ? ` Runs with no test count, scored 0: ${credit.uncountedA} of ${c.a.arm}, ${credit.uncountedB} of ${c.b.arm}.`
      : '';
  return (
    `**Hidden tests passed** (partial credit: each run's share of its task's hidden tests, tasks weighted equally). ` +
    `${c.a.arm} ${pct(credit.a)}, ${c.b.arm} ${pct(credit.b)}; ${c.b.arm} minus ${c.a.arm}: ${points(d.difference)} points ` +
    `(95% CI ${points(d.ci.lo)} to ${points(d.ci.hi)}, ${d.pairs} tasks), exact sign-flip p = ${d.p.toFixed(3)}.${uncounted}`
  );
};

const armRow = (s: ArmSummary): string =>
  tableRow([
    s.arm,
    s.settings === null ? '–' : `\`${s.settings.model}\``,
    `${s.passed}/${s.runs} ${pct(s.passRate.point)} (${pct(s.passRate.lo)}–${pct(s.passRate.hi)})`,
    fixed(s.meanWallS, 1),
    fixed(s.meanCompletionTokens),
    s.completionTokensPerPass === null ? '–' : fixed(s.completionTokensPerPass),
    fixed(s.meanSteps, 1),
    s.brokenToolCalls,
    describeEnds(s.ends),
  ]);

export const renderReport = (c: Comparison): string => {
  const unpaired =
    c.unpairedA + c.unpairedB > 0 ? ` Unpaired and left out: ${c.unpairedA} of ${c.a.arm}, ${c.unpairedB} of ${c.b.arm}.` : '';
  return [
    `# Paired task bench: ${c.a.arm} vs ${c.b.arm}`,
    '',
    `${c.pairs} paired runs over ${c.tasks.length} tasks.${unpaired}`,
    '',
    '| Arm | Model | Passed (95% Wilson) | Mean wall s | Mean completion tok | Completion tok per pass | Mean steps | Broken tool calls | Endings |',
    '|---|---|---|---|---|---|---|---|---|',
    armRow(c.a),
    armRow(c.b),
    '',
    `**Outcome.** Only ${c.a.arm} passed ${c.onlyAPassed} pairs; only ${c.b.arm} passed ${c.onlyBPassed}. ` +
      `Exact McNemar p = ${c.mcnemarP.toFixed(3)}.`,
    '',
    describeCredit(c, c.partialCredit),
    '',
    `**Cost, ${c.b.arm} over ${c.a.arm}** (geometric mean of per-task ratios, bootstrap over tasks):`,
    '',
    `- wall-clock per task: ${describeRatio(c.wallRatio)}`,
    `- completion tokens per task: ${describeRatio(c.completionTokenRatio)}`,
    `- wall-clock, tasks both arms passed every time: ${describeRatio(c.wallRatioBothPassed)}`,
    `- completion tokens, tasks both arms passed every time: ${describeRatio(c.completionTokenRatioBothPassed)}`,
    '',
    '## Per task',
    '',
    `| Task | Reps | ${c.a.arm} passed | ${c.b.arm} passed | Hidden tests | ${c.a.arm} tests passed | ${c.b.arm} tests passed | ${c.a.arm} wall s | ${c.b.arm} wall s | ${c.a.arm} tok | ${c.b.arm} tok |`,
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...c.tasks.map((t) =>
      tableRow([
        t.task,
        t.reps,
        t.passA,
        t.passB,
        t.credit === null ? '–' : t.credit.tests,
        t.credit === null ? '–' : pct(t.credit.a),
        t.credit === null ? '–' : pct(t.credit.b),
        fixed(t.wallMsA / 1000, 1),
        fixed(t.wallMsB / 1000, 1),
        fixed(t.tokensA),
        fixed(t.tokensB),
      ]),
    ),
    '',
  ].join('\n');
};
