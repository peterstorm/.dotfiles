export type Interval = readonly [start: number, end: number];

// normalize: the canonical form: sorted, non-empty, non-overlapping, non-touching.
export function normalize(intervals: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [start, end] of intervals) {
    if (start >= end) continue;
    const last = out[out.length - 1];
    if (last && start < last[1]) {
      out[out.length - 1] = [last[0], end];
    } else {
      out.push([start, end]);
    }
  }
  return out;
}

export function union(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  return normalize([...a, ...b]);
}

export function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const x = normalize(a);
  const y = normalize(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const [s1, e1] = x[i]!;
    const [s2, e2] = y[j]!;
    const start = Math.max(s1, s2);
    const end = Math.min(e1, e2);
    if (start < end) out.push([start, end]);
    if (e1 < e2) i++;
    else j++;
  }
  return out;
}
