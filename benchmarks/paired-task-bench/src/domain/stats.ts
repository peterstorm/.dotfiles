// The statistics a paired comparison needs, pure and seeded.

export type Interval = Readonly<{ lo: number; hi: number }>;

// wilson: the 95% Wilson score interval for K successes in N trials.
export const wilson = (k: number, n: number, z = 1.959963984540054): Interval => {
  if (n === 0) return { lo: 0, hi: 1 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
};

// mcnemarExact: the two-sided exact McNemar p-value for B pairs only arm A passed and
// C pairs only arm B passed (a binomial test of B against B + C at one half).
export const mcnemarExact = (b: number, c: number): number => {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let term = 2 ** -n; // C(n, 0) / 2^n
  let tail = term;
  for (let i = 1; i <= k; i += 1) {
    term = (term * (n - i + 1)) / i;
    tail += term;
  }
  return Math.min(1, 2 * tail);
};

// mulberry32: a seeded source of uniform numbers in [0, 1); the same seed draws the
// same sequence, so a report's intervals are reproducible.
export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export type Pair = Readonly<{ a: number; b: number }>;

const meanLogRatio = (pairs: readonly Pair[]): number =>
  pairs.reduce((sum, p) => sum + Math.log(p.b / p.a), 0) / pairs.length;

const quantile = (sorted: readonly number[], q: number): number => {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  const l = sorted[lo] ?? Number.NaN;
  const h = sorted[hi] ?? Number.NaN;
  return l + (h - l) * (at - lo);
};

// bootstrapInterval: the 95% percentile interval of STATISTIC over RESAMPLES resamples
// of PAIRS (non-empty) drawn with replacement.
const bootstrapInterval = (
  pairs: readonly Pair[],
  statistic: (sample: readonly Pair[]) => number,
  random: () => number,
  resamples: number,
): Interval => {
  const draws: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    const sample = Array.from({ length: pairs.length }, () => pairs[Math.floor(random() * pairs.length)] as Pair);
    draws.push(statistic(sample));
  }
  draws.sort((x, y) => x - y);
  return { lo: quantile(draws, 0.025), hi: quantile(draws, 0.975) };
};

export type RatioEstimate = Readonly<{ ratio: number; ci: Interval; pairs: number }>;

// pairedRatio: how many times arm B's quantity is arm A's, as the geometric mean of the
// per-task ratios, with a 95% percentile bootstrap interval over tasks. Pairs with a
// zero or negative side carry no ratio and are left out (counted in `pairs`).
export const pairedRatio = (pairs: readonly Pair[], random: () => number, resamples = 4000): RatioEstimate | null => {
  const usable = pairs.filter((p) => p.a > 0 && p.b > 0);
  if (usable.length === 0) return null;
  const ci = bootstrapInterval(usable, meanLogRatio, random, resamples);
  return { ratio: Math.exp(meanLogRatio(usable)), ci: { lo: Math.exp(ci.lo), hi: Math.exp(ci.hi) }, pairs: usable.length };
};

const meanDifference = (pairs: readonly Pair[]): number => pairs.reduce((sum, p) => sum + (p.b - p.a), 0) / pairs.length;

// signFlipP: the two-sided p-value of the paired permutation test of DIFFERENCES around 0.
// Under "the arms are alike" each difference is as likely negated, so the p-value is the
// share of the 2^n sign assignments whose sum is at least as far from 0 as the observed
// one. Exact up to 20 differences; beyond, estimated from SAMPLES random assignments.
const signFlipP = (differences: readonly number[], random: () => number, samples = 100_000): number => {
  const observed = Math.abs(differences.reduce((s, d) => s + d, 0));
  const tolerance = 1e-9 * (1 + differences.reduce((s, d) => s + Math.abs(d), 0));
  const atLeast = (signs: (i: number) => number): boolean =>
    Math.abs(differences.reduce((s, d, i) => s + signs(i) * d, 0)) >= observed - tolerance;
  if (differences.length <= 20) {
    const assignments = 2 ** differences.length;
    let extreme = 0;
    for (let mask = 0; mask < assignments; mask += 1) if (atLeast((i) => ((mask >> i) & 1 ? -1 : 1))) extreme += 1;
    return extreme / assignments;
  }
  let extreme = 0;
  for (let s = 0; s < samples; s += 1) if (atLeast(() => (random() < 0.5 ? -1 : 1))) extreme += 1;
  return (extreme + 1) / (samples + 1);
};

export type DifferenceEstimate = Readonly<{ difference: number; ci: Interval; p: number; pairs: number }>;

// pairedDifference: arm B's quantity minus arm A's, as the mean of the per-task
// differences, with a 95% percentile bootstrap interval over tasks and the sign-flip
// permutation p-value. null without pairs.
export const pairedDifference = (pairs: readonly Pair[], random: () => number, resamples = 4000): DifferenceEstimate | null => {
  if (pairs.length === 0) return null;
  return {
    difference: meanDifference(pairs),
    ci: bootstrapInterval(pairs, meanDifference, random, resamples),
    p: signFlipP(pairs.map((p) => p.b - p.a), random),
    pairs: pairs.length,
  };
};

export const mean = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : xs.reduce((s, x) => s + x, 0) / xs.length);
