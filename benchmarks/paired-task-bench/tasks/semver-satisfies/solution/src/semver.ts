type V = [number, number, number];
type Op = '<' | '<=' | '>' | '>=' | '=';
type Comparator = { op: Op; v: V };

const NUM = '(0|[1-9]\\d*)';
const XNUM = '(0|[1-9]\\d*|[xX*])';
const VERSION = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`);
const PARTIAL = new RegExp(`^${XNUM}(?:\\.${XNUM}(?:\\.${XNUM})?)?$`);

const parseVersion = (s: string): V => {
  const m = VERSION.exec(s.trim());
  if (!m) throw new TypeError(`invalid version: ${s}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};

type Partial = [number | null, number | null, number | null];
const parsePartial = (s: string): Partial => {
  if (s === '') return [null, null, null];
  const m = PARTIAL.exec(s);
  if (!m) throw new TypeError(`invalid range part: ${s}`);
  const part = (x: string | undefined) => (x === undefined || /^[xX*]$/.test(x) ? null : Number(x));
  const p: Partial = [part(m[1]), part(m[2]), part(m[3])];
  // after a wildcard, everything is a wildcard
  if (p[0] === null) return [null, null, null];
  if (p[1] === null) return [p[0], null, null];
  return p;
};

const cmp = (a: V, b: V): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const test = (v: V, c: Comparator): boolean => {
  const d = cmp(v, c.v);
  switch (c.op) {
    case '<': return d < 0;
    case '<=': return d <= 0;
    case '>': return d > 0;
    case '>=': return d >= 0;
    case '=': return d === 0;
  }
};

const ANY: Comparator[] = [];
const lower = (p: Partial): V => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
// The first version after everything P covers (P must not be all wildcards).
const after = (p: Partial): V =>
  p[1] === null ? [p[0]! + 1, 0, 0] : p[2] === null ? [p[0]!, p[1] + 1, 0] : [p[0]!, p[1], p[2] + 1];

const xrange = (p: Partial): Comparator[] =>
  p[0] === null ? ANY : p[2] !== null ? [{ op: '=', v: lower(p) }] : [{ op: '>=', v: lower(p) }, { op: '<', v: after(p) }];

const withOp = (op: Op, p: Partial): Comparator[] => {
  if (op === '=') return xrange(p);
  const full = p[2] !== null;
  if (p[0] === null) return op === '<' || op === '>' ? [{ op: '<', v: [0, 0, 0] }] : ANY;
  switch (op) {
    case '>': return full ? [{ op: '>', v: lower(p) }] : [{ op: '>=', v: after(p) }];
    case '>=': return [{ op: '>=', v: lower(p) }];
    case '<': return [{ op: '<', v: lower(p) }];
    case '<=': return full ? [{ op: '<=', v: lower(p) }] : [{ op: '<', v: after(p) }];
  }
};

const tilde = (p: Partial): Comparator[] => {
  if (p[0] === null) return ANY;
  const upper: V = p[1] === null ? [p[0] + 1, 0, 0] : [p[0], p[1] + 1, 0];
  return [{ op: '>=', v: lower(p) }, { op: '<', v: upper }];
};

const caret = (p: Partial): Comparator[] => {
  const [M, m, pa] = p;
  if (M === null) return ANY;
  let upper: V;
  if (M > 0 || m === null) upper = [M + 1, 0, 0];
  else if (m > 0 || pa === null) upper = [0, m + 1, 0];
  else upper = [0, 0, pa + 1];
  return [{ op: '>=', v: lower(p) }, { op: '<', v: upper }];
};

const parseSet = (set: string): Comparator[] => {
  const s = set.trim();
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(s);
  if (hyphen) {
    const from = parsePartial(hyphen[1]!);
    const to = parsePartial(hyphen[2]!);
    const lo: Comparator[] = from[0] === null ? ANY : [{ op: '>=', v: lower(from) }];
    const hi: Comparator[] = to[0] === null ? ANY : to[2] !== null ? [{ op: '<=', v: lower(to) }] : [{ op: '<', v: after(to) }];
    return [...lo, ...hi];
  }
  if (s === '') return ANY;
  // join operators to their versions: ">= 1.2.3" -> ">=1.2.3"
  const tokens = s.replace(/(<=|>=|<|>|=|~|\^)\s+/g, '$1').split(/\s+/);
  return tokens.flatMap((t) => {
    const m = /^(<=|>=|<|>|=|~|\^)?(.*)$/.exec(t)!;
    const op = m[1];
    const p = parsePartial(m[2]!);
    if (m[2] === '' && op !== undefined) throw new TypeError(`operator without version: ${t}`);
    if (op === '~') return tilde(p);
    if (op === '^') return caret(p);
    return op === undefined ? xrange(p) : withOp(op as Op, p);
  });
};

// satisfies: whether VERSION is in RANGE (npm range semantics, release versions only).
// Throws a TypeError when either is malformed.
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  const sets = range.split('||').map(parseSet);
  return sets.some((set) => set.every((c) => test(v, c)));
}
