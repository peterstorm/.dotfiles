import { expect, test } from 'bun:test';
import { build } from './build.ts';
import { affectedBy, parseGraph, topologicalOrder } from './graph.ts';
import type { BuildGraph, Hash, RunnerContext, TargetSpec } from './types.ts';

const t = (id: string, deps: string[] = [], inputs: string[] = []): TargetSpec => ({ id, deps, inputs });

const graphOf = (specs: TargetSpec[]): BuildGraph => {
  const parsed = parseGraph(specs);
  if (!parsed.ok) throw new Error(`unexpected ${JSON.stringify(parsed.error)}`);
  return parsed.value;
};

// A runner whose output is a function of what it is given.
const runner = (id: string, ctx: RunnerContext): Hash => `${id}(${[...ctx.inputs.values(), ...ctx.deps.values()].join(',')})`;

test('canonical order: dependencies first, smallest ready id next', () => {
  const graph = graphOf([t('app', ['lib', 'util']), t('util'), t('lib', ['util']), t('docs')]);
  expect(topologicalOrder(graph)).toEqual(['docs', 'util', 'lib', 'app']);
});

test('a two-target cycle is reported from its smallest id', () => {
  expect(parseGraph([t('b', ['a']), t('a', ['b'])])).toEqual({ ok: false, error: { kind: 'cycle', cycle: ['a', 'b'] } });
});

test('affectedBy follows dependants', () => {
  const graph = graphOf([t('app', ['lib'], ['app.ts']), t('lib', [], ['lib.ts']), t('other', [], ['other.ts'])]);
  expect(affectedBy(graph, ['lib.ts'])).toEqual(['lib', 'app']);
});

test('first build runs everything; a second with nothing changed runs nothing', () => {
  const graph = graphOf([t('app', ['lib'], ['app.ts']), t('lib', [], ['lib.ts'])]);
  const files = new Map([
    ['app.ts', 'h1'],
    ['lib.ts', 'h2'],
  ]);
  const first = build(graph, new Map(), files, runner);
  if (!first.ok) throw new Error('unexpected');
  expect(first.value.runs).toEqual(['lib', 'app']);
  const second = build(graph, first.value.state, files, runner);
  if (!second.ok) throw new Error('unexpected');
  expect(second.value.runs).toEqual([]);
  expect(second.value.outcomes.get('app')).toEqual({ kind: 'up-to-date', output: 'app(h1,lib(h2))' });
});
