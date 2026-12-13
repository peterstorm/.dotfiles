// One incremental build with early cutoff. Each target is compared with its own record
// (the input hashes and dependency outputs it was last built from), so a dependency
// rebuilt to the same output leaves its dependants up to date.

import { graphIndex } from './graph.ts';
import { err, ok, type Result } from './result.ts';
import type {
  BuildError,
  BuildGraph,
  BuildReport,
  BuildState,
  FilePath,
  Hash,
  RebuildReason,
  Runner,
  TargetId,
  TargetOutcome,
  TargetRecord,
  TargetSpec,
} from './types.ts';

const sameKeys = (keys: ReadonlySet<string>, map: ReadonlyMap<string, unknown>): boolean => {
  if (keys.size !== map.size) return false;
  for (const key of keys) if (!map.has(key)) return false;
  return true;
};

const differs = (current: ReadonlyMap<string, Hash>, recorded: ReadonlyMap<string, Hash>): boolean => {
  for (const [key, hash] of current) if (recorded.get(key) !== hash) return true;
  return false;
};

// Whether a target can keep its record, or why it must be rebuilt.
type Freshness = Readonly<{ kind: 'fresh'; output: Hash }> | Readonly<{ kind: 'stale'; reason: RebuildReason }>;

const stale = (reason: RebuildReason): Freshness => ({ kind: 'stale', reason });

const freshness = (
  spec: TargetSpec,
  record: TargetRecord | undefined,
  inputs: ReadonlyMap<FilePath, Hash>,
  deps: ReadonlyMap<TargetId, Hash>,
): Freshness => {
  if (record === undefined) return stale('new');
  if (!sameKeys(new Set(spec.inputs), record.inputs) || !sameKeys(new Set(spec.deps), record.deps)) return stale('graph-changed');
  if (differs(inputs, record.inputs)) return stale('inputs-changed');
  if (differs(deps, record.deps)) return stale('deps-changed');
  return { kind: 'fresh', output: record.output };
};

// The goals and everything they depend on; every target when goals are absent.
const closureOf = (graph: BuildGraph, goals: readonly TargetId[] | undefined): Result<ReadonlySet<TargetId>, BuildError> => {
  if (goals === undefined) return ok(new Set(graph.targets.keys()));
  const unknown = goals.find((id) => !graph.targets.has(id));
  if (unknown !== undefined) return err({ kind: 'unknown-goal', id: unknown });
  const closure = new Set<TargetId>(goals);
  const frontier = [...closure];
  for (let head = 0; head < frontier.length; head += 1) {
    for (const dep of graph.targets.get(frontier[head] as TargetId)?.deps ?? []) {
      if (closure.has(dep)) continue;
      closure.add(dep);
      frontier.push(dep);
    }
  }
  return ok(closure);
};

const outputOf = (outcome: TargetOutcome | undefined): Hash | undefined =>
  outcome?.kind === 'rebuilt' || outcome?.kind === 'up-to-date' ? outcome.output : undefined;

export const build = (
  graph: BuildGraph,
  previous: BuildState,
  files: ReadonlyMap<FilePath, Hash>,
  runner: Runner,
  goals?: readonly TargetId[],
): Result<BuildReport, BuildError> => {
  const closure = closureOf(graph, goals);
  if (!closure.ok) return closure;
  const outcomes = new Map<TargetId, TargetOutcome>();
  const runs: TargetId[] = [];
  const state = new Map<TargetId, TargetRecord>();
  for (const [id, record] of previous) if (graph.targets.has(id)) state.set(id, record);

  for (const id of graphIndex(graph).order) {
    const spec = graph.targets.get(id);
    if (spec === undefined || !closure.value.has(id)) continue;
    const { outcome, record } = decide(spec, previous.get(id), files, outcomes, runner, runs);
    outcomes.set(id, outcome);
    if (outcome.kind === 'failed') state.delete(id);
    if (record !== undefined) state.set(id, record);
  }
  return ok({ outcomes, runs, state });
};

// A target's outcome, and its new record when it was rebuilt.
type Decision = Readonly<{ outcome: TargetOutcome; record?: TargetRecord }>;

const decide = (
  spec: TargetSpec,
  previous: TargetRecord | undefined,
  files: ReadonlyMap<FilePath, Hash>,
  outcomes: ReadonlyMap<TargetId, TargetOutcome>,
  runner: Runner,
  runs: TargetId[],
): Decision => {
  const blockedBy = spec.deps.filter((dep) => {
    const kind = outcomes.get(dep)?.kind;
    return kind === 'failed' || kind === 'skipped';
  });
  if (blockedBy.length > 0) return { outcome: { kind: 'skipped', blockedBy } };
  const missing = spec.inputs.find((path) => !files.has(path));
  if (missing !== undefined) return { outcome: { kind: 'failed', error: { kind: 'missing-input', path: missing } } };

  const inputs = new Map<FilePath, Hash>();
  for (const path of spec.inputs) if (!inputs.has(path)) inputs.set(path, files.get(path) as Hash);
  const deps = new Map<TargetId, Hash>(spec.deps.map((dep) => [dep, outputOf(outcomes.get(dep)) as Hash]));
  const verdict = freshness(spec, previous, inputs, deps);
  if (verdict.kind === 'fresh') return { outcome: { kind: 'up-to-date', output: verdict.output } };

  runs.push(spec.id);
  let output: Hash;
  try {
    output = runner(spec.id, { inputs, deps });
  } catch (error) {
    return { outcome: { kind: 'failed', error } };
  }
  const changed = previous === undefined || previous.output !== output;
  return { outcome: { kind: 'rebuilt', reason: verdict.reason, output, changed }, record: { output, inputs, deps } };
};
