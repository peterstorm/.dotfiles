// Graph validation, the canonical topological order, the canonical cycle and the
// affected set. Every traversal is iterative: chains may be 200,000 targets long.

import { MinHeap } from './heap.ts';
import { err, ok, type Result } from './result.ts';
import type { BuildGraph, FilePath, GraphError, TargetId, TargetSpec } from './types.ts';

// Derived from a graph's targets once and memoised per graph value.
type GraphIndex = Readonly<{
  order: readonly TargetId[];
  dependants: ReadonlyMap<TargetId, readonly TargetId[]>;
}>;

const indexes = new WeakMap<BuildGraph, GraphIndex>();

const reverseEdges = (targets: ReadonlyMap<TargetId, TargetSpec>): Map<TargetId, TargetId[]> => {
  const dependants = new Map<TargetId, TargetId[]>();
  for (const id of targets.keys()) dependants.set(id, []);
  for (const spec of targets.values()) for (const dep of spec.deps) dependants.get(dep)?.push(spec.id);
  return dependants;
};

// Kahn's algorithm taking the smallest ready id. Returns fewer ids than targets when
// the graph has a cycle.
const kahn = (targets: ReadonlyMap<TargetId, TargetSpec>, dependants: ReadonlyMap<TargetId, readonly TargetId[]>): TargetId[] => {
  const waiting = new Map<TargetId, number>();
  const ready = new MinHeap();
  for (const spec of targets.values()) {
    waiting.set(spec.id, spec.deps.length);
    if (spec.deps.length === 0) ready.push(spec.id);
  }
  const order: TargetId[] = [];
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    order.push(id);
    for (const user of dependants.get(id) ?? []) {
      const left = (waiting.get(user) ?? 0) - 1;
      waiting.set(user, left);
      if (left === 0) ready.push(user);
    }
  }
  return order;
};

export const graphIndex = (graph: BuildGraph): GraphIndex => {
  const known = indexes.get(graph);
  if (known !== undefined) return known;
  const dependants = reverseEdges(graph.targets);
  const index = { order: kahn(graph.targets, dependants), dependants };
  indexes.set(graph, index);
  return index;
};

// Targets that lie on a cycle: members of a strongly connected component of size > 1,
// or with a self-edge. Iterative Tarjan.
const onCycle = (targets: ReadonlyMap<TargetId, TargetSpec>): Set<TargetId> => {
  const index = new Map<TargetId, number>();
  const low = new Map<TargetId, number>();
  const onStack = new Set<TargetId>();
  const stack: TargetId[] = [];
  const result = new Set<TargetId>();
  let counter = 0;
  for (const root of targets.keys()) {
    if (index.has(root)) continue;
    const frames: Array<{ id: TargetId; next: number }> = [{ id: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1] as { id: TargetId; next: number };
      const deps = targets.get(frame.id)?.deps ?? [];
      if (frame.next < deps.length) {
        const dep = deps[frame.next] as TargetId;
        frame.next += 1;
        if (!index.has(dep)) {
          index.set(dep, counter);
          low.set(dep, counter);
          counter += 1;
          stack.push(dep);
          onStack.add(dep);
          frames.push({ id: dep, next: 0 });
        } else if (onStack.has(dep)) {
          low.set(frame.id, Math.min(low.get(frame.id) ?? 0, index.get(dep) ?? 0));
        }
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent !== undefined) low.set(parent.id, Math.min(low.get(parent.id) ?? 0, low.get(frame.id) ?? 0));
      if (low.get(frame.id) !== index.get(frame.id)) continue;
      const component: TargetId[] = [];
      for (;;) {
        const member = stack.pop() as TargetId;
        onStack.delete(member);
        component.push(member);
        if (member === frame.id) break;
      }
      const selfLoop = component.length === 1 && deps.includes(frame.id);
      if (component.length > 1 || selfLoop) for (const member of component) result.add(member);
    }
  }
  return result;
};

// The shortest cycle through the smallest target on a cycle, lexicographically smallest
// among the shortest, starting at that target.
const canonicalCycle = (
  targets: ReadonlyMap<TargetId, TargetSpec>,
  dependants: ReadonlyMap<TargetId, readonly TargetId[]>,
): TargetId[] => {
  let start: TargetId | undefined;
  for (const id of onCycle(targets)) if (start === undefined || id < start) start = id;
  if (start === undefined) return [];
  // distance[v]: fewest edges from v to start, found by BFS over reverse edges.
  const distance = new Map<TargetId, number>([[start, 0]]);
  const frontier: TargetId[] = [start];
  for (let head = 0; head < frontier.length; head += 1) {
    const id = frontier[head] as TargetId;
    const d = (distance.get(id) ?? 0) + 1;
    for (const user of dependants.get(id) ?? []) {
      if (distance.has(user)) continue;
      distance.set(user, d);
      frontier.push(user);
    }
  }
  const stepTo = (from: TargetId, wanted: number): TargetId | undefined => {
    let best: TargetId | undefined;
    for (const dep of targets.get(from)?.deps ?? []) {
      if (distance.get(dep) === wanted && (best === undefined || dep < best)) best = dep;
    }
    return best;
  };
  let length = Number.POSITIVE_INFINITY;
  for (const dep of targets.get(start)?.deps ?? []) length = Math.min(length, (distance.get(dep) ?? Number.POSITIVE_INFINITY) + 1);
  const cycle: TargetId[] = [start];
  let current = start;
  for (let left = length - 1; left > 0; left -= 1) {
    const next = stepTo(current, left);
    if (next === undefined) break;
    cycle.push(next);
    current = next;
  }
  return cycle;
};

const firstProblem = (specs: readonly TargetSpec[]): GraphError | undefined => {
  const ids = new Set<TargetId>();
  for (const spec of specs) {
    if (ids.has(spec.id)) return { kind: 'duplicate-target', id: spec.id };
    ids.add(spec.id);
  }
  for (const spec of specs) {
    const seen = new Set<TargetId>();
    for (const dep of spec.deps) {
      if (seen.has(dep)) return { kind: 'duplicate-dependency', target: spec.id, dep };
      seen.add(dep);
    }
  }
  for (const spec of specs) {
    for (const dep of spec.deps) if (!ids.has(dep)) return { kind: 'unknown-dependency', target: spec.id, dep };
  }
  return undefined;
};

export const parseGraph = (specs: readonly TargetSpec[]): Result<BuildGraph, GraphError> => {
  const problem = firstProblem(specs);
  if (problem !== undefined) return err(problem);
  const targets = new Map(specs.map((spec) => [spec.id, spec]));
  const graph: BuildGraph = { targets };
  const { order, dependants } = graphIndex(graph);
  if (order.length < targets.size) return err({ kind: 'cycle', cycle: canonicalCycle(targets, dependants) });
  return ok(graph);
};

export const topologicalOrder = (graph: BuildGraph): readonly TargetId[] => graphIndex(graph).order;

export const affectedBy = (graph: BuildGraph, changed: Iterable<FilePath>): readonly TargetId[] => {
  const paths = new Set(changed);
  const { order, dependants } = graphIndex(graph);
  const hit = new Set<TargetId>();
  const frontier: TargetId[] = [];
  for (const spec of graph.targets.values()) {
    if (spec.inputs.some((p) => paths.has(p))) {
      hit.add(spec.id);
      frontier.push(spec.id);
    }
  }
  for (let head = 0; head < frontier.length; head += 1) {
    for (const user of dependants.get(frontier[head] as TargetId) ?? []) {
      if (hit.has(user)) continue;
      hit.add(user);
      frontier.push(user);
    }
  }
  return order.filter((id) => hit.has(id));
};
