import { describe, expect, test } from 'bun:test';
import { applyPatch, diff, PatchError } from '../src/index.ts';

const freeze = (xs: string[]): readonly string[] => Object.freeze([...xs]);
const L = freeze(Array.from({ length: 20 }, (_, i) => `l${i + 1}`));
// rep: L with some lines replaced by others ([] deletes the line).
const rep = (m: Record<string, string[]>): readonly string[] => freeze(L.flatMap((l) => m[l] ?? [l]));

let seed = 20261213;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed % n;
};

// ---------------------------------------------------------------- reference helpers

const lcsLength = (a: readonly string[], b: readonly string[]): number => {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    prev = cur;
  }
  return prev[b.length]!;
};

// editDistance: the minimal number of deleted plus inserted lines (Myers, length only).
const editDistance = (a: readonly string[], b: readonly string[]): number => {
  const n = a.length;
  const m = b.length;
  const off = n + m + 1;
  const v = new Int32Array(2 * (n + m) + 3);
  for (let d = 0; d <= n + m; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return d;
    }
  }
  throw new Error('unreachable');
};

type RefHunk = { oldStart: number; oldCount: number; newStart: number; newCount: number; header: string; body: string[] };
const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/;
const range = (start: number, count: number) => (count === 1 ? `${start}` : `${start},${count}`);
const index0 = (start: number, count: number) => (count === 0 ? start : start - 1);

// readPatch: the hunks of a patch diff produced, checking the line format on the way.
const readPatch = (patch: string): RefHunk[] => {
  if (patch === '') return [];
  expect(patch.endsWith('\n')).toBe(true);
  const hunks: RefHunk[] = [];
  for (const line of patch.slice(0, -1).split('\n')) {
    const m = HEADER.exec(line);
    if (m !== null) {
      const h = {
        oldStart: Number(m[1]),
        oldCount: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newCount: m[4] === undefined ? 1 : Number(m[4]),
        header: line,
        body: [],
      };
      expect(line).toBe(`@@ -${range(h.oldStart, h.oldCount)} +${range(h.newStart, h.newCount)} @@`);
      hunks.push(h);
      continue;
    }
    expect(hunks.length).toBeGreaterThan(0);
    expect([' ', '-', '+']).toContain(line[0]);
    hunks[hunks.length - 1]!.body.push(line);
  }
  return hunks;
};

// checkDiff: every property the spec gives diff(a, b), checked from the patch text alone.
const checkDiff = (a: readonly string[], b: readonly string[], patch: string, expectedChanges: number): void => {
  const hunks = readPatch(patch);
  if (expectedChanges === 0) {
    expect(patch).toBe('');
    return;
  }
  expect(hunks.length).toBeGreaterThan(0);
  let changes = 0;
  let oldEnd = -1; // index just past the previous hunk's old range (-1: no hunk yet)
  const rebuilt: string[] = [];
  let at = 0;
  for (const h of hunks) {
    const olds = h.body.filter((l) => l[0] !== '+').map((l) => l.slice(1));
    const news = h.body.filter((l) => l[0] !== '-').map((l) => l.slice(1));
    expect(olds.length).toBe(h.oldCount);
    expect(news.length).toBe(h.newCount);
    if (h.oldCount > 0) expect(h.oldStart).toBeGreaterThan(0);
    if (h.newCount > 0) expect(h.newStart).toBeGreaterThan(0);
    const oi = index0(h.oldStart, h.oldCount);
    const ni = index0(h.newStart, h.newCount);
    // The ranges name the right lines of a and b.
    expect(olds).toEqual(a.slice(oi, oi + h.oldCount));
    expect(news).toEqual(b.slice(ni, ni + h.newCount));
    // At least one unshown line of a between hunks.
    if (oldEnd >= 0) expect(oi).toBeGreaterThan(oldEnd);
    oldEnd = oi + h.oldCount;
    rebuilt.push(...a.slice(at, oi));
    expect(ni).toBe(rebuilt.length);
    rebuilt.push(...news);
    at = oi + h.oldCount;

    const tags = h.body.map((l) => l[0]).join('');
    changes += tags.replaceAll(' ', '').length;
    expect(tags).toMatch(/[-+]/);
    // Context: 3 at each edge unless the file ends there, at most 6 in a row inside.
    const lead = /^ */.exec(tags)![0].length;
    const trail = / *$/.exec(tags)![0].length;
    expect(lead).toBeLessThanOrEqual(3);
    expect(trail).toBeLessThanOrEqual(3);
    if (lead < 3) expect(oi).toBe(0);
    if (trail < 3) expect(oi + h.oldCount).toBe(a.length);
    expect(tags).not.toMatch(/ {7}/);
    // Deletions before insertions within a run.
    expect(tags).not.toContain('+-');
  }
  rebuilt.push(...a.slice(at));
  expect(rebuilt).toEqual([...b]);
  expect(changes).toBe(expectedChanges);
};

const failure = (f: () => unknown): unknown => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(PatchError);
    const { kind, hunk } = e as PatchError;
    return { kind, hunk };
  }
  return 'no error';
};
const MALFORMED = { kind: 'malformed', hunk: null };
const mismatch = (hunk: number) => ({ kind: 'mismatch', hunk });

// ---------------------------------------------------------------- diff: unique outputs

describe('diff: outputs the rules make unique', () => {
  const cases: Array<[string, readonly string[], readonly string[], string]> = [
    ['equal', L, L, ''],
    ['both empty', freeze([]), freeze([]), ''],
    ['one line replaced', freeze(['x']), freeze(['y']), '@@ -1 +1 @@\n-x\n+y\n'],
    ['from empty', freeze([]), freeze(['x', 'y']), '@@ -0,0 +1,2 @@\n+x\n+y\n'],
    ['to empty', freeze(['x', 'y']), freeze([]), '@@ -1,2 +0,0 @@\n-x\n-y\n'],
    ['an empty line added to nothing', freeze([]), freeze(['']), '@@ -0,0 +1 @@\n+\n'],
    ['nothing in common', freeze(['a', 'b']), freeze(['c', 'd']), '@@ -1,2 +1,2 @@\n-a\n-b\n+c\n+d\n'],
    ['middle replaced', L, rep({ l10: ['X'] }), '@@ -7,7 +7,7 @@\n l7\n l8\n l9\n-l10\n+X\n l11\n l12\n l13\n'],
    ['first line replaced', L, rep({ l1: ['X'] }), '@@ -1,4 +1,4 @@\n-l1\n+X\n l2\n l3\n l4\n'],
    ['second line replaced', L, rep({ l2: ['X'] }), '@@ -1,5 +1,5 @@\n l1\n-l2\n+X\n l3\n l4\n l5\n'],
    ['last line deleted', L, rep({ l20: [] }), '@@ -17,4 +17,3 @@\n l17\n l18\n l19\n-l20\n'],
    ['line appended', L, freeze([...L, 'Y']), '@@ -18,3 +18,4 @@\n l18\n l19\n l20\n+Y\n'],
    ['line prepended', L, freeze(['P', ...L]), '@@ -1,3 +1,4 @@\n+P\n l1\n l2\n l3\n'],
    ['line inserted', L, rep({ l10: ['l10', 'X'] }), '@@ -8,6 +8,7 @@\n l8\n l9\n l10\n+X\n l11\n l12\n l13\n'],
    ['run of changes', L, rep({ l10: [], l11: ['X', 'Y', 'Z'] }), '@@ -7,8 +7,9 @@\n l7\n l8\n l9\n-l10\n-l11\n+X\n+Y\n+Z\n l12\n l13\n l14\n'],
    ['short file, both ends', freeze(['l1', 'l2', 'l3']), freeze(['l2']), '@@ -1,3 +1 @@\n-l1\n l2\n-l3\n'],
    [
      'gap of 6 merges',
      L,
      rep({ l5: ['X'], l12: ['Y'] }),
      '@@ -2,14 +2,14 @@\n l2\n l3\n l4\n-l5\n+X\n l6\n l7\n l8\n l9\n l10\n l11\n-l12\n+Y\n l13\n l14\n l15\n',
    ],
    [
      'gap of 7 splits',
      L,
      rep({ l5: ['X'], l13: ['Y'] }),
      '@@ -2,7 +2,7 @@\n l2\n l3\n l4\n-l5\n+X\n l6\n l7\n l8\n@@ -10,7 +10,7 @@\n l10\n l11\n l12\n-l13\n+Y\n l14\n l15\n l16\n',
    ],
    ['first and last deleted', L, rep({ l1: [], l20: [] }), '@@ -1,4 +1,3 @@\n-l1\n l2\n l3\n l4\n@@ -17,4 +16,3 @@\n l17\n l18\n l19\n-l20\n'],
    [
      'three changes, two hunks',
      L,
      rep({ l2: ['A'], l9: ['B'], l17: [] }),
      '@@ -1,12 +1,12 @@\n l1\n-l2\n+A\n l3\n l4\n l5\n l6\n l7\n l8\n-l9\n+B\n l10\n l11\n l12\n@@ -14,7 +14,6 @@\n l14\n l15\n l16\n-l17\n l18\n l19\n l20\n',
    ],
    [
      'lines that look like patch syntax',
      freeze(['+a', '-b', ' c', '@@ -1 +1 @@', '', '\\ x']),
      freeze(['+a', '-b', ' c', '@@ -1 +1 @@', ' ', '\\ x']),
      '@@ -2,5 +2,5 @@\n -b\n  c\n @@ -1 +1 @@\n-\n+ \n \\ x\n',
    ],
  ];
  for (const [name, a, b, expected] of cases) test(name, () => expect(diff(a, b)).toBe(expected));

  test('a 2,000-line file against one with nothing in common', () => {
    const a = freeze(Array.from({ length: 2000 }, (_, i) => `a${i}`));
    const b = freeze(Array.from({ length: 2000 }, (_, i) => `b${i}`));
    const lines = diff(a, b).split('\n');
    expect(lines.length).toBe(4002);
    expect(lines[0]).toBe('@@ -1,2000 +1,2000 @@');
    expect(lines.slice(1, 2001)).toEqual(a.map((l) => `-${l}`));
    expect(lines.slice(2001, 4001)).toEqual(b.map((l) => `+${l}`));
    expect(lines[4001]).toBe('');
  });
});

// ---------------------------------------------------------------- diff: properties

describe('diff: properties on generated inputs', () => {
  const pick = (alphabet: readonly string[], n: number) => Array.from({ length: n }, () => alphabet[rand(alphabet.length)]!);
  // mutate: A with a few runs of lines deleted and/or inserted.
  const mutate = (a: readonly string[], alphabet: readonly string[], edits: number): string[] => {
    const b = [...a];
    for (let e = 0; e < edits; e++) {
      const at = rand(b.length + 1);
      b.splice(at, rand(3), ...pick(alphabet, rand(3)));
    }
    return b;
  };
  const run = (alphabet: readonly string[], maxLen: number, rounds: number, related: boolean) => {
    for (let r = 0; r < rounds; r++) {
      const a = freeze(pick(alphabet, rand(maxLen + 1)));
      const b = freeze(related ? mutate(a, alphabet, 1 + rand(5)) : pick(alphabet, rand(maxLen + 1)));
      const patch = diff(a, b);
      checkDiff(a, b, patch, a.length + b.length - 2 * lcsLength(a, b));
      expect(applyPatch(a, patch)).toEqual([...b]);
    }
  };

  test('two-letter alphabet, unrelated inputs', () => run(['a', 'b'], 14, 400, false));
  test('small alphabet with syntax-like lines', () => run(['a', 'b', '', ' ', '+', '-x', '@@ -1 +1 @@'], 20, 400, false));
  test('small alphabet, few edits', () => run(['a', 'b', 'c'], 40, 300, true));
  test('long files, few edits (hunk splitting and merging)', () => {
    const alphabet = Array.from({ length: 30 }, (_, i) => `t${i}`);
    run(alphabet, 80, 400, true);
  });
  test('mostly distinct lines, few edits', () => {
    const alphabet = Array.from({ length: 500 }, (_, i) => `u${i}`);
    run(alphabet, 60, 300, true);
  });

  // Aligning on lines that occur once in each file (patience-style anchors) is not minimal here.
  test('unique lines are not forced to match', () => {
    const cases: Array<[string[], string[]]> = [
      [['U', 'x', 'x', 'x', 'x'], ['x', 'x', 'x', 'x', 'U']],
      [['A', 'B', 'c', 'c', 'c', 'c', 'c'], ['c', 'c', 'c', 'c', 'c', 'B', 'A']],
      [['p', 'q', 'M', 'r', 's', 't', 'u'], ['r', 's', 't', 'u', 'M', 'p', 'q']],
    ];
    for (const [a, b] of cases) {
      const patch = diff(freeze(a), freeze(b));
      checkDiff(a, b, patch, a.length + b.length - 2 * lcsLength(a, b));
    }
  });
});

// ---------------------------------------------------------------- applyPatch

describe('applyPatch', () => {
  test('the empty patch returns a copy', () => {
    const out = applyPatch(L, '');
    expect(out).toEqual([...L]);
    expect(out).not.toBe(L);
  });
  test('applies what diff makes', () => {
    const b = rep({ l2: ['A'], l9: ['B'], l17: [] });
    expect(applyPatch(L, diff(L, b))).toEqual([...b]);
  });
  test('zero-context insertion after a line', () => {
    expect(applyPatch(L, '@@ -5,0 +6,2 @@\n+x\n+y\n')).toEqual([...rep({ l5: ['l5', 'x', 'y'] })]);
  });
  test('zero-context deletion', () => {
    expect(applyPatch(L, '@@ -6 +5,0 @@\n-l6\n')).toEqual([...rep({ l6: [] })]);
  });
  test('zero-context changes at the very start and end', () => {
    expect(applyPatch(L, '@@ -0,0 +1 @@\n+P\n')).toEqual(['P', ...L]);
    expect(applyPatch(L, '@@ -1 +0,0 @@\n-l1\n')).toEqual(L.slice(1));
    expect(applyPatch(L, '@@ -20,0 +21 @@\n+Z\n')).toEqual([...L, 'Z']);
  });
  test('to and from empty files', () => {
    expect(applyPatch([], '@@ -0,0 +1,2 @@\n+x\n+y\n')).toEqual(['x', 'y']);
    expect(applyPatch(freeze(['x', 'y']), '@@ -1,2 +0,0 @@\n-x\n-y\n')).toEqual([]);
  });
  test('+ lines before - lines, and explicit counts of 1', () => {
    expect(applyPatch(L, '@@ -2,2 +2,2 @@\n+X\n-l2\n l3\n')).toEqual([...rep({ l2: ['X'] })]);
    expect(applyPatch(L, '@@ -10,1 +10,1 @@\n-l10\n+X\n')).toEqual([...rep({ l10: ['X'] })]);
  });
  test('wide context and several hunks, the second right after the first', () => {
    const patch = '@@ -1,6 +1,6 @@\n l1\n l2\n l3\n l4\n l5\n-l6\n+X\n@@ -7 +7,2 @@\n-l7\n+Y\n+Z\n@@ -15,2 +16 @@\n-l15\n l16\n';
    expect(applyPatch(L, patch)).toEqual([...rep({ l6: ['X'], l7: ['Y', 'Z'], l15: [] })]);
  });
  test('new start follows the lines earlier hunks add', () => {
    expect(applyPatch(L, '@@ -1,2 +1,3 @@\n l1\n+X\n l2\n@@ -10,2 +11,2 @@\n l10\n-l11\n+Y\n')).toEqual([
      ...rep({ l1: ['l1', 'X'], l11: ['Y'] }),
    ]);
  });
  test('lines that look like patch syntax', () => {
    const a = freeze(['@@ -1 +1 @@', '', ' ', '-', '+', '\\']);
    const b = freeze(['@@ -1 +1 @@', '-', '', '+', '++', '\\', '@@']);
    expect(applyPatch(a, diff(a, b))).toEqual([...b]);
  });
  test('the input is not modified', () => {
    const a = ['l1', 'l2', 'l3'];
    applyPatch(a, '@@ -2 +2 @@\n-l2\n+X\n');
    expect(a).toEqual(['l1', 'l2', 'l3']);
  });

  describe('malformed', () => {
    const cases: Array<[string, string]> = [
      ['not a patch', 'garbage\n'],
      ['just a newline', '\n'],
      ['file headers', '--- a\n+++ b\n@@ -1 +1 @@\n-l1\n+X\n'],
      ['text after the header', '@@ -1 +1 @@ section\n-l1\n+X\n'],
      ['a count left empty', '@@ -1, +1 @@\n-l1\n+X\n'],
      ['body line with an unknown prefix', '@@ -1 +1 @@\n-l1\n*X\n'],
      ['empty line inside a body', '@@ -1,2 +1,2 @@\n l1\n\n-l2\n+X\n'],
      ['empty line between hunks', '@@ -1 +1 @@\n-l1\n+X\n\n@@ -5 +5 @@\n-l5\n+Y\n'],
      ['body shorter than its counts', '@@ -1,3 +1,3 @@\n l1\n-l2\n+X\n'],
      ['header with no body', '@@ -1 +1 @@\n'],
      ['body longer than its counts', '@@ -1 +1 @@\n-l1\n+X\n+Y\n'],
      ['no-newline marker', '@@ -20 +20 @@\n-l20\n+X\n\\ No newline at end of file\n'],
      ['hunk that changes nothing', '@@ -1 +1 @@\n l1\n'],
      ['non-empty range at line 0', '@@ -0,1 +0,1 @@\n-l1\n+X\n'],
      ['overlapping hunks', '@@ -1,3 +1,3 @@\n l1\n-l2\n+X\n l3\n@@ -3,2 +3,2 @@\n l3\n-l4\n+Y\n'],
      ['hunks out of order', '@@ -10,2 +10,2 @@\n l10\n-l11\n+X\n@@ -2,2 +2,2 @@\n l2\n-l3\n+Y\n'],
      ['new start ignores the line an earlier hunk added', '@@ -1,2 +1,3 @@\n l1\n+X\n l2\n@@ -10,2 +10,2 @@\n l10\n-l11\n+Y\n'],
      ['new start of a single hunk off by one', '@@ -7,3 +8,3 @@\n l7\n-l8\n+X\n l9\n'],
      ['malformed wins over an earlier mismatch', '@@ -1 +1 @@\n-WRONG\n+X\n@@ -5 +5 @@ junk\n-l5\n+Y\n'],
    ];
    for (const [name, patch] of cases) test(name, () => expect(failure(() => applyPatch(L, patch))).toEqual(MALFORMED));
  });

  describe('mismatch', () => {
    test('a context line differs', () => {
      expect(failure(() => applyPatch(L, '@@ -7,7 +7,7 @@\n l7\n l8\n l9\n-l10\n+X\n l11\n l12\n lXX\n'))).toEqual(mismatch(0));
    });
    test('a removed line differs in the second hunk', () => {
      const patch = '@@ -2,7 +2,7 @@\n l2\n l3\n l4\n-l5\n+X\n l6\n l7\n l8\n@@ -10,7 +10,7 @@\n l10\n l11\n l12\n-l99\n+Y\n l14\n l15\n l16\n';
      expect(failure(() => applyPatch(L, patch))).toEqual(mismatch(1));
    });
    test('the first mismatching hunk is named', () => {
      const patch = '@@ -2 +2 @@\n-l2\n+X\n@@ -5 +5 @@\n-nope\n+Y\n@@ -9 +9 @@\n-nope\n+Z\n';
      expect(failure(() => applyPatch(L, patch))).toEqual(mismatch(1));
    });
    test('old range runs past the end', () => {
      expect(failure(() => applyPatch(L, '@@ -20,2 +20,2 @@\n l20\n-l21\n+X\n'))).toEqual(mismatch(0));
    });
    test('insertion point past the end', () => {
      expect(failure(() => applyPatch(L, '@@ -21,0 +22 @@\n+x\n'))).toEqual(mismatch(0));
    });
    test('no fuzz: the right lines one position off do not apply', () => {
      expect(failure(() => applyPatch(L, '@@ -9,3 +9,3 @@\n l10\n-l11\n+X\n l12\n'))).toEqual(mismatch(0));
    });
    test('a patch applied twice', () => {
      const patch = diff(L, rep({ l10: ['X'] }));
      expect(failure(() => applyPatch(applyPatch(L, patch), patch))).toEqual(mismatch(0));
    });
    test('a patch applied to a shorter file', () => {
      expect(failure(() => applyPatch(L.slice(0, 10), diff(L, rep({ l10: ['X'] }))))).toEqual(mismatch(0));
    });
  });
});

// ---------------------------------------------------------------- 50,000 lines

// bigCase: 50,000 lines and a copy changed at 12 places, the first and the last line
// among them. With an empty pool every line is distinct; otherwise 40% come from the pool.
const bigCase = (caseSeed: number, pool: readonly string[]) => {
  let s = caseSeed;
  const r = (n: number) => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s % n;
  };
  const a = Array.from({ length: 50_000 }, (_, i) =>
    pool.length > 0 && r(10) < 4 ? pool[r(pool.length)]! : `line ${i} ${r(1_000_000_000).toString(36)}`,
  );
  const at = new Set<number>([0, a.length - 1]);
  while (at.size < 12) at.add(r(a.length));
  let fresh = 0;
  let changes = 0;
  const b: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (!at.has(i)) {
      b.push(a[i]!);
      continue;
    }
    const op = r(3); // 0 replace the line, 1 delete it, 2 insert before it
    if (op !== 2) changes++;
    if (op !== 1) {
      const added = 1 + r(3);
      for (let k = 0; k < added; k++) b.push(`new ${fresh++}`);
      changes += added;
    }
    if (op === 2) b.push(a[i]!);
  }
  return { a: a as readonly string[], b: b as readonly string[], changes };
};

// The bound separates O((n+m)·D) from O(n·m). Measured 2026-12-13 in the sandbox image
// under its limits (4 CPUs, 4 GiB), on these inputs: the reference takes 28–41 ms;
// textbook Myers takes 42–47 ms (a full copy of V per step), 252–266 ms when it builds the
// script with unshift (itself quadratic, with a small constant). O(n·m) takes 3.5–3.9 s
// for LCS lengths alone over interned integer ids and ~14–15 s over the strings, and a
// full (n+1)×(m+1) table runs out of memory. 1 s leaves ~25x over the reference and
// ≥3.5x under the fastest O(n·m) seen. (These inputs are not frozen: indexing a frozen
// array is far slower in Bun, which would only make an O(n·m) attempt run for minutes.)
// Bun cannot interrupt a synchronous call, so only the bound decides.
describe('50,000 lines', () => {
  const timed = (a: readonly string[], b: readonly string[]) => {
    const start = performance.now();
    const patch = diff(a, b);
    return { patch, ms: performance.now() - start };
  };

  test('distinct lines, 12 changed places', () => {
    const { a, b, changes } = bigCase(20261213, []);
    const { patch, ms } = timed(a, b);
    expect(ms).toBeLessThan(1000);
    checkDiff(a, b, patch, changes);
    expect(applyPatch(a, patch)).toEqual([...b]);
  }, 120_000);

  test('many repeated lines, 12 changed places', () => {
    const { a, b } = bigCase(1213, ['', '}', '  }', '{', '  return;', '// --', 'end', '  x++;']);
    const { patch, ms } = timed(a, b);
    expect(ms).toBeLessThan(1000);
    checkDiff(a, b, patch, editDistance(a, b));
    expect(applyPatch(a, patch)).toEqual([...b]);
  }, 120_000);
});
