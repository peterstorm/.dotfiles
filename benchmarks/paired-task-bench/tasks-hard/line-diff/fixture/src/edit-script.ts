import type { Edit } from './types.ts';

// editScript: a shortest edit script from `a` to `b`, via the classic longest-common-
// subsequence table. lcs[i][j] is the length of an LCS of a[i..] and b[j..].
export function editScript(a: readonly string[], b: readonly string[]): Edit[] {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const row = lcs[i]!;
    const below = lcs[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
    }
  }

  const out: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'equal', line: a[i]! });
      i++;
      j++;
    } else if (lcs[i]![j + 1]! >= lcs[i + 1]![j]!) {
      out.push({ kind: 'insert', line: b[j]! });
      j++;
    } else {
      out.push({ kind: 'delete', line: a[i]! });
      i++;
    }
  }
  for (; i < n; i++) out.push({ kind: 'delete', line: a[i]! });
  for (; j < m; j++) out.push({ kind: 'insert', line: b[j]! });
  return out;
}
