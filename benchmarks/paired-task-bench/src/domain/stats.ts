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

export type RatioEstimate = Readonly<{ ratio: number; ci: Interval; pairs: number }>;

// pairedRatio: how many times arm B's quantity is arm A's, as the geometric mean of the
// per-task ratios, with a 95% percentile bootstrap interval over tasks. Pairs with a
// zero or negative side carry no ratio and are left out (counted in `pairs`).
export const pairedRatio = (pairs: readonly Pair[], random: () => number, resamples = 4000): RatioEstimate | null => {
  const usable = pairs.filter((p) => p.a > 0 && p.b > 0);
  if (usable.length === 0) return null;
  const estimate = meanLogRatio(usable);
  const draws: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    const sample = Array.from({ length: usable.length }, () => usable[Math.floor(random() * usable.length)] as Pair);
    draws.push(meanLogRatio(sample));
  }
  draws.sort((x, y) => x - y);
  return {
    ratio: Math.exp(estimate),
    ci: { lo: Math.exp(quantile(draws, 0.025)), hi: Math.exp(quantile(draws, 0.975)) },
    pairs: usable.length,
  };
};

export const mean = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : xs.reduce((s, x) => s + x, 0) / xs.length);
