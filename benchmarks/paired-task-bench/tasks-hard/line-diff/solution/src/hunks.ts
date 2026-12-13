import type { Edit, Hunk } from './types.ts';

export const CONTEXT = 3;

// groupHunks: cuts an edit script into hunks. Each change keeps up to CONTEXT unchanged
// lines on each side; two changes separated by at most 2·CONTEXT unchanged lines share a
// hunk (their context would meet or overlap).
export function groupHunks(edits: readonly Edit[], context: number = CONTEXT): Hunk[] {
  // Where each edit sits in a and b.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let i = 0;
  let j = 0;
  for (const e of edits) {
    oldAt.push(i);
    newAt.push(j);
    if (e.kind !== 'insert') i++;
    if (e.kind !== 'delete') j++;
  }

  const changes: number[] = [];
  edits.forEach((e, k) => {
    if (e.kind !== 'equal') changes.push(k);
  });
  if (changes.length === 0) return [];

  // Clusters of change indices [first, last].
  const clusters: Array<[number, number]> = [];
  let first = changes[0]!;
  let last = first;
  for (const k of changes.slice(1)) {
    const gap = k - last - 1;
    if (gap > 2 * context) {
      clusters.push([first, last]);
      first = k;
    }
    last = k;
  }
  clusters.push([first, last]);

  return clusters.map(([s, e]) => {
    const lo = Math.max(0, s - context);
    const hi = Math.min(edits.length - 1, e + context);
    const slice = edits.slice(lo, hi + 1);
    return {
      oldIndex: oldAt[lo]!,
      newIndex: newAt[lo]!,
      oldCount: slice.filter((x) => x.kind !== 'insert').length,
      newCount: slice.filter((x) => x.kind !== 'delete').length,
      edits: slice,
    };
  });
}
