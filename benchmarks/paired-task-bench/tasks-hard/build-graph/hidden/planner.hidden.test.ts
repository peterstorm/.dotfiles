import { describe, expect, test } from 'bun:test';
import { build } from '../src/build.ts';
import { affectedBy, parseGraph, topologicalOrder } from '../src/graph.ts';
import type { BuildGraph, BuildReport, BuildState, Hash, Runner, RunnerContext, TargetSpec } from '../src/types.ts';

const t = (id: string, deps: string[] = [], inputs: string[] = []): TargetSpec => ({ id, deps, inputs });

const graphOf = (specs: TargetSpec[]): BuildGraph => {
  const parsed = parseGraph(specs);
  if (!parsed.ok) throw new Error(`unexpected ${JSON.stringify(parsed.error)}`);
  return parsed.value;
};

const errorOf = (specs: TargetSpec[]) => {
  const parsed = parseGraph(specs);
  if (parsed.ok) throw new Error('expected an error');
  return parsed.error;
};

// A runner whose outputs the test sets per id; an Error value is thrown. It records
// each call's id and context entries.
const scripted = (outputs: Record<string, Hash | Error> = {}) => {
  const calls: Array<{ id: string; inputs: Array<[string, string]>; deps: Array<[string, string]> }> = [];
  const run: Runner = (id: string, ctx: RunnerContext) => {
    calls.push({ id, inputs: [...ctx.inputs], deps: [...ctx.deps] });
    const out = outputs[id] ?? `${id}@1`;
    if (out instanceof Error) throw out;
    return out;
  };
  return { run, calls, outputs };
};

const files = (entries: Record<string, string>): Map<string, string> => new Map(Object.entries(entries));

const report = (
  graph: BuildGraph,
  previous: BuildState,
  fs: ReadonlyMap<string, string>,
  runner: Runner,
  goals?: readonly string[],
): BuildReport => {
  const r = build(graph, previous, fs, runner, goals);
  if (!r.ok) throw new Error(`unexpected ${JSON.stringify(r.error)}`);
  return r.value;
};

const kinds = (r: BuildReport) => [...r.outcomes].map(([id, o]) => [id, o.kind === 'rebuilt' ? `rebuilt:${o.reason}` : o.kind]);

// --- parseGraph: validation

describe('parseGraph validation', () => {
  test('an empty spec list is a valid empty graph', () => {
    expect(topologicalOrder(graphOf([]))).toEqual([]);
  });

  test('duplicate-target reports the first spec that repeats an earlier id', () => {
    expect(errorOf([t('b'), t('a'), t('c'), t('a'), t('b')])).toEqual({ kind: 'duplicate-target', id: 'a' });
  });

  test('duplicate-target wins over every later check', () => {
    expect(errorOf([t('a', ['missing', 'x', 'x']), t('z', ['z']), t('a')])).toEqual({ kind: 'duplicate-target', id: 'a' });
  });

  test('duplicate-dependency: first repeat in spec order, then deps order', () => {
    expect(errorOf([t('a', ['b', 'c']), t('b', ['c', 'd', 'c', 'd']), t('c', ['d', 'd']), t('d')])).toEqual({
      kind: 'duplicate-dependency',
      target: 'b',
      dep: 'c',
    });
  });

  test('duplicate-dependency wins over an unknown dependency in an earlier spec', () => {
    expect(errorOf([t('a', ['nope']), t('b', ['a', 'a'])])).toEqual({ kind: 'duplicate-dependency', target: 'b', dep: 'a' });
  });

  test('a repeated unknown dependency is a duplicate-dependency', () => {
    expect(errorOf([t('a', ['q', 'q'])])).toEqual({ kind: 'duplicate-dependency', target: 'a', dep: 'q' });
  });

  test('unknown-dependency: first in spec order, then deps order', () => {
    expect(errorOf([t('a', ['b', 'missing1']), t('b', ['missing0'])])).toEqual({
      kind: 'unknown-dependency',
      target: 'a',
      dep: 'missing1',
    });
  });

  test('unknown-dependency wins over a cycle', () => {
    expect(errorOf([t('a', ['b']), t('b', ['a', 'zz'])])).toEqual({ kind: 'unknown-dependency', target: 'b', dep: 'zz' });
  });

  test('duplicate inputs are not an error', () => {
    expect(parseGraph([t('a', [], ['x.ts', 'x.ts'])]).ok).toBe(true);
  });
});

// --- parseGraph: the canonical cycle

describe('canonical cycle', () => {
  const cycle = (specs: TargetSpec[]) => {
    const e = errorOf(specs);
    if (e.kind !== 'cycle') throw new Error(`expected a cycle, got ${JSON.stringify(e)}`);
    return e.cycle;
  };

  test('a self-dependency is a one-target cycle', () => {
    expect(cycle([t('m'), t('a', ['m', 'a'])])).toEqual(['a']);
  });

  test('the smallest target on any cycle starts it, here not the self-loop', () => {
    expect(cycle([t('b', ['b']), t('c', ['a']), t('a', ['c'])])).toEqual(['a', 'c']);
  });

  test('rotation starts at the smallest id, following dependency edges', () => {
    expect(cycle([t('d', ['b']), t('b', ['c']), t('c', ['d'])])).toEqual(['b', 'c', 'd']);
  });

  test('direction: s depends on the next element', () => {
    expect(cycle([t('a', ['c']), t('c', ['b']), t('b', ['a'])])).toEqual(['a', 'c', 'b']);
  });

  test('a target that only depends on a cycle is not on it', () => {
    expect(cycle([t('a', ['x']), t('x', ['y']), t('y', ['x'])])).toEqual(['x', 'y']);
  });

  test('a target that only is depended on by a cycle is not on it', () => {
    expect(cycle([t('a'), t('x', ['y', 'a']), t('y', ['x'])])).toEqual(['x', 'y']);
  });

  test('a target on a path between two cycles is not on a cycle', () => {
    expect(
      cycle([t('b', ['c', 'a']), t('c', ['b']), t('a', ['d']), t('d', ['e']), t('e', ['d'])]),
    ).toEqual(['b', 'c']);
  });

  test('the shortest cycle through s wins over a lexicographically smaller longer one', () => {
    expect(cycle([t('a', ['z', 'b']), t('z', ['a']), t('b', ['c']), t('c', ['a'])])).toEqual(['a', 'z']);
  });

  test('among the shortest, the smallest sequence; the choice is made at every step', () => {
    expect(cycle([t('a', ['m', 'k']), t('m', ['x']), t('k', ['y']), t('x', ['a']), t('y', ['a'])])).toEqual(['a', 'k', 'y']);
    expect(cycle([t('a', ['b']), t('b', ['d', 'c']), t('c', ['a']), t('d', ['a'])])).toEqual(['a', 'b', 'c']);
  });

  test('a lexicographically smaller first step that cannot close the cycle in time loses', () => {
    // a→b→e→a and a→c→d→a are both length 3; b < c, and from b the only way back is short.
    // a→b→f→g→a is longer. So: [a, b, e].
    expect(
      cycle([t('a', ['c', 'b']), t('b', ['f', 'e']), t('c', ['d']), t('d', ['a']), t('e', ['a']), t('f', ['g']), t('g', ['a'])]),
    ).toEqual(['a', 'b', 'e']);
    // Here b only reaches a through a long path, so c wins although b < c.
    expect(cycle([t('a', ['b', 'c']), t('b', ['f']), t('f', ['g']), t('g', ['a']), t('c', ['a'])])).toEqual(['a', 'c']);
  });

  test('ids compare by code units: uppercase before lowercase', () => {
    expect(cycle([t('a', ['b']), t('b', ['a']), t('C', ['B']), t('B', ['C'])])).toEqual(['B', 'C']);
  });

  test('a long chain into a cycle does not overflow the stack', () => {
    const n = 200_000;
    const specs: TargetSpec[] = [];
    for (let i = 0; i < n; i += 1) specs.push(t(`n${i}`, i + 1 < n ? [`n${i + 1}`] : ['loop-b']));
    specs.push(t('loop-b', ['loop-c']), t('loop-c', ['loop-b']));
    expect(cycle(specs)).toEqual(['loop-b', 'loop-c']);
  }, 60_000);

  test('a 200,000-target cycle is found and rotated', () => {
    const n = 200_000;
    const id = (i: number) => `k${String(i).padStart(6, '0')}`;
    const specs: TargetSpec[] = [];
    for (let i = n - 1; i >= 0; i -= 1) specs.push(t(id(i), [id((i + 1) % n)]));
    const c = cycle(specs);
    expect(c.length).toBe(n);
    expect(c.slice(0, 3)).toEqual([id(0), id(1), id(2)]);
    expect(c[n - 1]).toBe(id(n - 1));
  }, 60_000);
});

// --- topologicalOrder

describe('topologicalOrder', () => {
  test('ids compare by code units, not locale or number', () => {
    expect(topologicalOrder(graphOf([t('t9'), t('t10'), t('a'), t('T1'), t('B')]))).toEqual(['B', 'T1', 'a', 't10', 't9']);
  });

  test('smallest ready next, not depth-first and not level by level', () => {
    expect(topologicalOrder(graphOf([t('a', ['z']), t('z'), t('b')]))).toEqual(['b', 'z', 'a']);
    expect(topologicalOrder(graphOf([t('y', ['x']), t('x'), t('d', ['c']), t('c')]))).toEqual(['c', 'd', 'x', 'y']);
  });

  test('independent of the order of the specs', () => {
    const specs = [t('app', ['lib', 'ui']), t('lib', ['core']), t('ui', ['core', 'theme']), t('core'), t('theme'), t('cli', ['lib'])];
    const expected = ['core', 'lib', 'cli', 'theme', 'ui', 'app'];
    expect(topologicalOrder(graphOf(specs))).toEqual(expected);
    expect(topologicalOrder(graphOf([...specs].reverse()))).toEqual(expected);
  });

  test('a dependency listed late still comes first', () => {
    expect(topologicalOrder(graphOf([t('a', ['b', 'c', 'd']), t('b'), t('c', ['b']), t('d', ['c'])]))).toEqual(['b', 'c', 'd', 'a']);
  });
});

// --- affectedBy

describe('affectedBy', () => {
  const graph = graphOf([
    t('app', ['lib', 'ui'], ['app.ts']),
    t('lib', ['core'], ['lib.ts', 'shared.ts']),
    t('ui', ['core'], ['ui.ts', 'shared.ts']),
    t('core', [], ['core.ts']),
    t('docs', [], ['README.md']),
    t('test', ['lib'], ['lib.test.ts']),
  ]);

  test('direct users of a path and all their dependants, once each, in canonical order', () => {
    expect(affectedBy(graph, ['core.ts'])).toEqual(['core', 'lib', 'test', 'ui', 'app']);
    expect(affectedBy(graph, ['shared.ts'])).toEqual(['lib', 'test', 'ui', 'app']);
  });

  test('several paths, duplicates and unknown paths', () => {
    expect(affectedBy(graph, new Set(['README.md', 'lib.test.ts', 'nowhere.ts']))).toEqual(['docs', 'test']);
    expect(affectedBy(graph, ['app.ts', 'app.ts'])).toEqual(['app']);
  });

  test('nothing changed, nothing affected', () => {
    expect(affectedBy(graph, [])).toEqual([]);
    expect(affectedBy(graph, ['nowhere.ts'])).toEqual([]);
  });
});

// --- build

describe('build basics', () => {
  const graph = graphOf([t('app', ['lib', 'util'], ['app.ts']), t('lib', ['util'], ['lib.ts']), t('util', [], ['util.ts']), t('docs', [], ['doc.md'])]);
  const fs = files({ 'app.ts': 'A1', 'lib.ts': 'L1', 'util.ts': 'U1', 'doc.md': 'D1' });

  test('first build: every target is new, in canonical order', () => {
    const { run } = scripted();
    const r = report(graph, new Map(), fs, run);
    expect(r.runs).toEqual(['docs', 'util', 'lib', 'app']);
    expect([...r.outcomes]).toEqual([
      ['docs', { kind: 'rebuilt', reason: 'new', output: 'docs@1', changed: true }],
      ['util', { kind: 'rebuilt', reason: 'new', output: 'util@1', changed: true }],
      ['lib', { kind: 'rebuilt', reason: 'new', output: 'lib@1', changed: true }],
      ['app', { kind: 'rebuilt', reason: 'new', output: 'app@1', changed: true }],
    ]);
  });

  test('the runner gets inputs and dep outputs in declaration order; the record is that context plus the output', () => {
    const g = graphOf([t('x', ['q', 'p'], ['z.ts', 'a.ts', 'z.ts']), t('p'), t('q')]);
    const { run, calls } = scripted({ p: 'P', q: 'Q', x: 'X' });
    const r = report(g, new Map(), files({ 'z.ts': 'hz', 'a.ts': 'ha' }), run);
    expect(calls.find((c) => c.id === 'x')).toEqual({
      id: 'x',
      inputs: [
        ['z.ts', 'hz'],
        ['a.ts', 'ha'],
      ],
      deps: [
        ['q', 'Q'],
        ['p', 'P'],
      ],
    });
    expect(r.state.get('x')).toEqual({ output: 'X', inputs: new Map([['z.ts', 'hz'], ['a.ts', 'ha']]), deps: new Map([['q', 'Q'], ['p', 'P']]) });
    expect(r.state.get('p')).toEqual({ output: 'P', inputs: new Map(), deps: new Map() });
  });

  test('nothing changed: nothing runs, every target up to date with its recorded output', () => {
    const { run } = scripted();
    const first = report(graph, new Map(), fs, run);
    const { run: run2, calls } = scripted();
    const second = report(graph, first.state, fs, run2);
    expect(calls).toEqual([]);
    expect(second.runs).toEqual([]);
    expect([...second.outcomes]).toEqual([
      ['docs', { kind: 'up-to-date', output: 'docs@1' }],
      ['util', { kind: 'up-to-date', output: 'util@1' }],
      ['lib', { kind: 'up-to-date', output: 'lib@1' }],
      ['app', { kind: 'up-to-date', output: 'app@1' }],
    ]);
    expect(second.state.get('lib')).toEqual(first.state.get('lib'));
  });

  test('build never mutates previous and returns a new state map', () => {
    const { run } = scripted();
    const first = report(graph, new Map(), fs, run);
    const snapshot = [...first.state].map(([id, rec]) => [id, rec.output, [...rec.inputs], [...rec.deps]]);
    const r = report(graph, first.state, files({ 'app.ts': 'A2', 'lib.ts': 'L1', 'util.ts': 'U2', 'doc.md': 'D1' }), scripted({ util: 'util@2' }).run);
    expect(r.state).not.toBe(first.state);
    expect([...first.state].map(([id, rec]) => [id, rec.output, [...rec.inputs], [...rec.deps]])).toEqual(snapshot);
    expect(r.state.get('util')?.output).toBe('util@2');
  });

  test('a goal that is not a target is an error and nothing runs', () => {
    const { run, calls } = scripted();
    expect(build(graph, new Map(), fs, run, ['lib', 'ghost', 'phantom'])).toEqual({ ok: false, error: { kind: 'unknown-goal', id: 'ghost' } });
    expect(calls).toEqual([]);
  });
});

describe('early cutoff', () => {
  // c depends on b depends on a.
  const chain = graphOf([t('c', ['b'], ['c.ts']), t('b', ['a'], ['b.ts']), t('a', [], ['a.ts'])]);
  const fs1 = files({ 'a.ts': '1', 'b.ts': '1', 'c.ts': '1' });
  const fs2 = files({ 'a.ts': '2', 'b.ts': '1', 'c.ts': '1' });
  const baseline = () => report(chain, new Map(), fs1, scripted({ a: 'a-v1', b: 'b-v1', c: 'c-v1' }).run);

  test('a dependency rebuilt to a new output rebuilds its dependant; one rebuilt to the same output stops there', () => {
    const r = report(chain, baseline().state, fs2, scripted({ a: 'a-v2', b: 'b-v1', c: 'c-v9' }).run);
    expect(r.runs).toEqual(['a', 'b']);
    expect([...r.outcomes]).toEqual([
      ['a', { kind: 'rebuilt', reason: 'inputs-changed', output: 'a-v2', changed: true }],
      ['b', { kind: 'rebuilt', reason: 'deps-changed', output: 'b-v1', changed: false }],
      ['c', { kind: 'up-to-date', output: 'c-v1' }],
    ]);
    expect(r.state.get('b')?.deps).toEqual(new Map([['a', 'a-v2']]));
  });

  test('an input change that leaves the output the same rebuilds nothing downstream', () => {
    const r = report(chain, baseline().state, fs2, scripted({ a: 'a-v1' }).run);
    expect(r.runs).toEqual(['a']);
    expect(kinds(r)).toEqual([
      ['a', 'rebuilt:inputs-changed'],
      ['b', 'up-to-date'],
      ['c', 'up-to-date'],
    ]);
    expect(r.outcomes.get('a')).toEqual({ kind: 'rebuilt', reason: 'inputs-changed', output: 'a-v1', changed: false });
    expect(r.state.get('a')?.inputs).toEqual(new Map([['a.ts', '2']]));
  });

  test('a dependant compares with its own record: building only the dependency first, then the dependant', () => {
    const base = baseline();
    const onlyA = report(chain, base.state, fs2, scripted({ a: 'a-v2' }).run, ['a']);
    expect([...onlyA.outcomes.keys()]).toEqual(['a']);
    expect(onlyA.state.get('b')).toEqual(base.state.get('b'));
    const r = report(chain, onlyA.state, fs2, scripted({ b: 'b-v2', c: 'c-v2' }).run, ['c']);
    expect(kinds(r)).toEqual([
      ['a', 'up-to-date'],
      ['b', 'rebuilt:deps-changed'],
      ['c', 'rebuilt:deps-changed'],
    ]);
  });

  test('after a partial build, a full build compares each target with its own record', () => {
    const base = baseline();
    const r1 = report(chain, base.state, fs2, scripted({ a: 'a-v2', b: 'b-v1' }).run, ['b']);
    expect(r1.runs).toEqual(['a', 'b']);
    const r2 = report(chain, r1.state, fs2, scripted().run);
    expect(r2.runs).toEqual([]);
  });
});

describe('rebuild reasons', () => {
  const fs = files({ 'x.ts': '1', 'y.ts': '1', 'z.ts': '1' });

  test('graph-changed: an input added (even though another input also changed)', () => {
    const before = report(graphOf([t('a', [], ['x.ts'])]), new Map(), fs, scripted().run);
    const r = report(graphOf([t('a', [], ['x.ts', 'y.ts'])]), before.state, files({ 'x.ts': '2', 'y.ts': '1' }), scripted().run);
    expect(r.outcomes.get('a')).toEqual({ kind: 'rebuilt', reason: 'graph-changed', output: 'a@1', changed: false });
  });

  test('graph-changed: a dependency removed; the removed target’s record is dropped', () => {
    const before = report(graphOf([t('a', ['b', 'c']), t('b'), t('c')]), new Map(), fs, scripted().run);
    expect([...before.state.keys()].sort()).toEqual(['a', 'b', 'c']);
    const r = report(graphOf([t('a', ['b']), t('b')]), before.state, fs, scripted().run);
    expect(kinds(r)).toEqual([
      ['b', 'up-to-date'],
      ['a', 'rebuilt:graph-changed'],
    ]);
    expect([...r.state.keys()].sort()).toEqual(['a', 'b']);
  });

  test('reordering deps or inputs, or listing an input twice, changes nothing', () => {
    const before = report(graphOf([t('a', ['b', 'c'], ['x.ts', 'y.ts']), t('b'), t('c')]), new Map(), fs, scripted().run);
    const r = report(graphOf([t('a', ['c', 'b'], ['y.ts', 'x.ts', 'y.ts']), t('b'), t('c')]), before.state, fs, scripted().run);
    expect(r.runs).toEqual([]);
    expect(r.outcomes.get('a')).toEqual({ kind: 'up-to-date', output: 'a@1' });
  });

  test('inputs-changed wins over deps-changed', () => {
    const g = graphOf([t('a', ['b'], ['x.ts']), t('b', [], ['y.ts'])]);
    const before = report(g, new Map(), fs, scripted().run);
    const r = report(g, before.state, files({ 'x.ts': '2', 'y.ts': '2' }), scripted({ b: 'b@2' }).run);
    expect(kinds(r)).toEqual([
      ['b', 'rebuilt:inputs-changed'],
      ['a', 'rebuilt:inputs-changed'],
    ]);
  });

  test('new wins over everything: a target whose record was removed', () => {
    const g = graphOf([t('a', [], ['x.ts'])]);
    const before = report(g, new Map(), fs, scripted().run);
    const r = report(g, new Map([...before.state].filter(([id]) => id !== 'a')), files({ 'x.ts': '9' }), scripted().run);
    expect(r.outcomes.get('a')).toEqual({ kind: 'rebuilt', reason: 'new', output: 'a@1', changed: true });
  });

  test('records of ids that are not targets are dropped; records outside the goals are kept', () => {
    const g = graphOf([t('a'), t('b')]);
    const stale = { output: 'old', inputs: new Map(), deps: new Map() };
    const r = report(g, new Map([['gone', stale], ['b', stale]]), fs, scripted().run, ['a']);
    expect([...r.outcomes.keys()]).toEqual(['a']);
    expect(r.state.has('gone')).toBe(false);
    expect(r.state.get('b')).toEqual(stale);
  });
});

describe('failures', () => {
  const g = graphOf([
    t('a', [], ['a.ts']),
    t('b', ['a'], ['b.ts']),
    t('x', [], ['x.ts']),
    t('c', ['b', 'x', 'a'], ['c.ts']),
    t('solo', [], ['solo.ts']),
  ]);
  const fs = files({ 'a.ts': '1', 'b.ts': '1', 'x.ts': '1', 'c.ts': '1', 'solo.ts': '1' });

  test('a throwing runner fails its target; dependants are skipped with blockedBy in deps order; others build', () => {
    const boom = new Error('compile error');
    const { run, calls } = scripted({ a: boom });
    const r = report(g, new Map(), fs, run);
    expect(calls.map((c) => c.id)).toEqual(['a', 'solo', 'x']);
    expect(r.runs).toEqual(['a', 'solo', 'x']);
    expect([...r.outcomes]).toEqual([
      ['a', { kind: 'failed', error: boom }],
      ['b', { kind: 'skipped', blockedBy: ['a'] }],
      ['solo', { kind: 'rebuilt', reason: 'new', output: 'solo@1', changed: true }],
      ['x', { kind: 'rebuilt', reason: 'new', output: 'x@1', changed: true }],
      ['c', { kind: 'skipped', blockedBy: ['b', 'a'] }],
    ]);
    expect([...r.state.keys()].sort()).toEqual(['solo', 'x']);
  });

  test('a thrown non-Error value is the error as is', () => {
    const r = report(graphOf([t('a')]), new Map(), fs, () => {
      throw 'plain string';
    });
    expect(r.outcomes.get('a')).toEqual({ kind: 'failed', error: 'plain string' });
  });

  test('failed loses its record, skipped keeps it; the next build catches up from the records', () => {
    const base = report(g, new Map(), fs, scripted({ a: 'A1', b: 'B1', c: 'C1' }).run);
    const fs2 = files({ 'a.ts': '2', 'b.ts': '1', 'x.ts': '1', 'c.ts': '1', 'solo.ts': '1' });
    const broken = report(g, base.state, fs2, scripted({ a: new Error('x') }).run);
    expect(broken.state.has('a')).toBe(false);
    expect(broken.state.get('b')).toEqual(base.state.get('b'));
    expect(broken.state.get('c')).toEqual(base.state.get('c'));
    // a is fixed and produces its old output again: a is new (changed, no record), but b
    // and c compare with their own records, which hold A1, so they are up to date.
    const healed = report(g, broken.state, fs2, scripted({ a: 'A1' }).run);
    expect(kinds(healed)).toEqual([
      ['a', 'rebuilt:new'],
      ['b', 'up-to-date'],
      ['solo', 'up-to-date'],
      ['x', 'up-to-date'],
      ['c', 'up-to-date'],
    ]);
    expect(healed.outcomes.get('a')).toEqual({ kind: 'rebuilt', reason: 'new', output: 'A1', changed: true });
  });

  test('after a skip, a dependency with a new output rebuilds the skipped dependants', () => {
    const base = report(g, new Map(), fs, scripted({ a: 'A1', b: 'B1', c: 'C1' }).run);
    const fs2 = files({ 'a.ts': '2', 'b.ts': '1', 'x.ts': '1', 'c.ts': '1', 'solo.ts': '1' });
    const broken = report(g, base.state, fs2, scripted({ a: new Error('x') }).run);
    const healed = report(g, broken.state, fs2, scripted({ a: 'A2', b: 'B2', c: 'C2' }).run);
    expect(kinds(healed)).toEqual([
      ['a', 'rebuilt:new'],
      ['b', 'rebuilt:deps-changed'],
      ['solo', 'up-to-date'],
      ['x', 'up-to-date'],
      ['c', 'rebuilt:deps-changed'],
    ]);
  });

  test('a missing input fails the target without calling the runner, even if it was up to date', () => {
    const base = report(g, new Map(), fs, scripted().run);
    const { run, calls } = scripted();
    const fs2 = files({ 'b.ts': '1', 'x.ts': '1', 'c.ts': '1', 'solo.ts': '1' });
    const r = report(g, base.state, fs2, run);
    expect(calls).toEqual([]);
    expect(r.outcomes.get('a')).toEqual({ kind: 'failed', error: { kind: 'missing-input', path: 'a.ts' } });
    expect(r.outcomes.get('b')).toEqual({ kind: 'skipped', blockedBy: ['a'] });
    expect(r.state.has('a')).toBe(false);
  });

  test('missing-input names the first missing path in inputs order', () => {
    const r = report(graphOf([t('m', [], ['ok.ts', 'q.ts', 'p.ts'])]), new Map(), files({ 'ok.ts': '1' }), scripted().run);
    expect(r.outcomes.get('m')).toEqual({ kind: 'failed', error: { kind: 'missing-input', path: 'q.ts' } });
  });

  test('skipped wins over a missing input of the skipped target itself', () => {
    const r = report(g, new Map(), files({ 'b.ts': '1', 'x.ts': '1', 'solo.ts': '1' }), scripted().run);
    expect(r.outcomes.get('a')?.kind).toBe('failed');
    expect(r.outcomes.get('c')).toEqual({ kind: 'skipped', blockedBy: ['b', 'a'] });
  });
});

describe('goals', () => {
  const g = graphOf([
    t('app', ['lib'], ['app.ts']),
    t('lib', ['core'], ['lib.ts']),
    t('core', [], ['core.ts']),
    t('tool', ['core'], ['tool.ts']),
    t('docs', [], ['doc.md']),
  ]);
  const fs = files({ 'app.ts': '1', 'lib.ts': '1', 'core.ts': '1', 'tool.ts': '1', 'doc.md': '1' });

  test('only the closure of the goals is considered, in canonical order', () => {
    const r = report(g, new Map(), fs, scripted().run, ['tool', 'lib', 'tool']);
    expect([...r.outcomes.keys()]).toEqual(['core', 'lib', 'tool']);
    expect(r.runs).toEqual(['core', 'lib', 'tool']);
    expect([...r.state.keys()].sort()).toEqual(['core', 'lib', 'tool']);
  });

  test('an empty goals array considers nothing and keeps the state', () => {
    const base = report(g, new Map(), fs, scripted().run);
    const r = report(g, base.state, files({}), scripted().run, []);
    expect(r.outcomes.size).toBe(0);
    expect(r.runs).toEqual([]);
    expect([...r.state.keys()].sort()).toEqual(['app', 'core', 'docs', 'lib', 'tool']);
  });
});

// --- Scale

// The stated scale. A chain 100,000 long rules out recursion that grows with the graph
// (Bun overflows at ~50,000 frames in the sandbox); 100,000 leaves ready at once while
// the chain is processed first rule out scanning the ready set on every step. The bound
// and its measurements are below.
test('scale: 200,000 targets, early cutoff on a long chain', () => {
  const chain = 100_000;
  const leaves = 100_000;
  const specs: TargetSpec[] = [];
  const fsEntries = new Map<string, string>();
  for (let i = 0; i < chain; i += 1) {
    specs.push(t(`c${i}`, i === 0 ? [] : [`c${i - 1}`], [`src/c${i}.ts`]));
    fsEntries.set(`src/c${i}.ts`, 'h');
  }
  const leafIds: string[] = [];
  for (let i = 0; i < leaves; i += 1) {
    leafIds.push(`l${i}`);
    specs.push(t(`l${i}`, [], [`src/l${i}.ts`]));
    fsEntries.set(`src/l${i}.ts`, 'h');
  }
  specs.push(t('sink', [...leafIds, `c${chain - 1}`], []));
  specs.reverse();

  const start = performance.now();
  const graph = graphOf(specs);
  const order = topologicalOrder(graph);
  const affected = affectedBy(graph, ['src/c0.ts']);
  const first = report(graph, new Map(), fsEntries, (id) => `${id}!`);
  const changed = new Map(fsEntries).set('src/c0.ts', 'h2');
  let calls = 0;
  const second = report(graph, first.state, changed, (id) => {
    calls += 1;
    return `${id}!`;
  });
  const elapsed = performance.now() - start;

  const chainIds = Array.from({ length: chain }, (_, i) => `c${i}`);
  expect(order).toEqual([...chainIds, ...[...leafIds].sort(), 'sink']);
  expect(affected).toEqual([...chainIds, 'sink']);
  expect(first.runs.length).toBe(chain + leaves + 1);
  expect(calls).toBe(1);
  expect(second.runs).toEqual(['c0']);
  expect(second.outcomes.get('c1')).toEqual({ kind: 'up-to-date', output: 'c1!' });
  expect(elapsed).toBeLessThan(BOUND_MS);
}, 600_000);

// Measured in the sandbox image (oven/bun 1.4.4, --cpus 4 --memory 4g) on 2026-12-13,
// timed span only: the reference 2.3–3.1 s (5 runs); the same code with a linear scan
// for the smallest ready id 195 s. 25 s leaves ~8x either way. A sorted array with
// binary-search insertion runs ~2.9 s on this graph and passes: the bound separates a
// per-step scan of the ready set, not every quadratic worst case.
const BOUND_MS = 25_000;
