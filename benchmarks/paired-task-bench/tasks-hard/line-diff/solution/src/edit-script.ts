import type { Edit } from './types.ts';

// editScript: a shortest edit script from `a` to `b` (Myers' O((n+m)·D) greedy algorithm,
// D the number of deleted plus inserted lines), with each run of changes ordered as all
// deletions, then all insertions.
export function editScript(a: readonly string[], b: readonly string[]): Edit[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const core = shortestPath(a.slice(pre, a.length - suf), b.slice(pre, b.length - suf));
  const head: Edit[] = a.slice(0, pre).map((line) => ({ kind: 'equal', line }));
  const tail: Edit[] = a.slice(a.length - suf).map((line) => ({ kind: 'equal', line }));
  return deletionsFirst([...head, ...core, ...tail]);
}

// shortestPath: Myers' forward greedy search. trace[d] holds the furthest-reaching x on
// each diagonal k in [-d, d] after d edits (stored at index k + d).
function shortestPath(a: readonly string[], b: readonly string[]): Edit[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) found = d;
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }

  const out: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && prev[k - 1 + d - 1]! < prev[k + 1 + d - 1]!);
    const prevK = down ? k + 1 : k - 1;
    const prevX = prev[prevK + d - 1]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push({ kind: 'equal', line: a[--x]! });
      y--;
    }
    if (down) out.push({ kind: 'insert', line: b[--y]! });
    else out.push({ kind: 'delete', line: a[--x]! });
  }
  while (x > 0) {
    out.push({ kind: 'equal', line: a[--x]! });
    y--;
  }
  return out.reverse();
}

// deletionsFirst: within each maximal run of non-equal edits, the deletions, then the insertions.
function deletionsFirst(edits: readonly Edit[]): Edit[] {
  const out: Edit[] = [];
  let dels: Edit[] = [];
  let ins: Edit[] = [];
  const flush = () => {
    out.push(...dels, ...ins);
    dels = [];
    ins = [];
  };
  for (const e of edits) {
    if (e.kind === 'delete') dels.push(e);
    else if (e.kind === 'insert') ins.push(e);
    else {
      flush();
      out.push(e);
    }
  }
  flush();
  return out;
}
