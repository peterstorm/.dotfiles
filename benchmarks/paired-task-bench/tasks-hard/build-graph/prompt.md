Implement the incremental build planner: `parseGraph`, `topologicalOrder` and `affectedBy` in `src/graph.ts`, and `build` in `src/build.ts`. The types are in `src/types.ts` and `Result` in `src/result.ts`. Keep every exported name and signature; you may add fields to `BuildGraph`, and add helper modules. All functions are pure: they never mutate their arguments.

**Ordering.** Wherever this statement says "smallest" or "sorted", ids are compared with JavaScript's `<` on strings (UTF-16 code-unit order, so `'B' < 'a'` and `'t10' < 't9'`), never `localeCompare` or numeric order.

**Scale.** Graphs may have 200,000 targets, and dependency chains 200,000 targets long. Every function must run in about O((V + E) log V) time, and nothing may recurse to a depth that grows with the graph (a recursive DFS overflows the stack).

A target **depends on** each id in its `deps`; edges point from a target to its dependencies.

## `parseGraph(specs)`

Returns `ok(graph)` or `err(error)` with the **first** problem found by these checks, run in this order (a check runs only when every earlier check found nothing):

1. **duplicate-target**: scanning the specs in order, the first spec whose `id` equals an earlier spec's id: `{ kind: 'duplicate-target', id }`.
2. **duplicate-dependency**: scanning the specs in order and each spec's `deps` in order, the first dep that already appeared earlier in the same spec's `deps`: `{ kind: 'duplicate-dependency', target, dep }`.
3. **unknown-dependency**: in the same scan order, the first dep that is not the id of any spec: `{ kind: 'unknown-dependency', target, dep }`.
4. **cycle**: if the graph has a cycle, `{ kind: 'cycle', cycle }` with the canonical cycle:
   - Let `s` be the smallest id among all targets that lie **on** a cycle (a target that can reach itself by following one or more edges; a target that only depends on a cycle, or sits on a path between two cycles, is not on a cycle). A target that lists itself in `deps` is on a cycle.
   - Among the cycles through `s`, take those with the fewest targets; among those, the one whose sequence, written starting at `s`, is smallest when compared element by element.
   - `cycle` is that sequence `[s, d1, …, dk]`: `s` depends on `d1`, `d1` on `d2`, …, and `dk` on `s`. `s` is not repeated at the end. A self-dependency gives `[s]`.

An input path listed twice in one target counts once. Duplicate input paths are not an error.

## `topologicalOrder(graph)`

The **canonical order**: every target, each after all of its dependencies. Whenever several targets have all their dependencies already placed, the smallest of them comes next. (Kahn's algorithm, always taking the smallest ready id.) Everywhere below, "in canonical order" means this order, restricted to the targets in question.

## `affectedBy(graph, changed)`

The targets that list one of the `changed` paths among their `inputs`, plus every target that depends on one of those, directly or transitively; each once, in canonical order. Paths that no target lists are ignored.

## `build(graph, previous, files, runner, goals?)`

`files` maps each existing source path to its current content hash. `previous` holds a `TargetRecord` per target from earlier builds. The **closure** of the goals is the goal targets plus all their dependencies, transitively. Without `goals`, the closure is every target; an empty `goals` array gives an empty closure. If a goal is not a target, return `err({ kind: 'unknown-goal', id })` for the first such goal (in `goals` order) and call the runner for nothing.

Visit the closure's targets in canonical order. For each target `t`, the first rule that applies decides its outcome:

1. **skipped**: some dependency of `t` has outcome `failed` or `skipped` in this build. `{ kind: 'skipped', blockedBy }`, where `blockedBy` lists those dependencies in the order of `t`'s `deps`.
2. **failed (missing input)**: some input of `t` is not a key of `files`. `{ kind: 'failed', error: { kind: 'missing-input', path } }` with the first such path in the order of `t`'s `inputs`.
3. Otherwise compare with the record `r = previous.get(t)`. The **current** hash of an input is `files.get(path)`; the current output of a dependency is the `output` of its outcome in this build (it is `rebuilt` or `up-to-date`, being earlier in canonical order). The reason is the first of:
   - `'new'`: there is no record;
   - `'graph-changed'`: the set of input paths of `t` differs from the set of keys of `r.inputs`, or the set of deps of `t` differs from the set of keys of `r.deps` (order does not matter);
   - `'inputs-changed'`: some input's current hash differs from `r.inputs`;
   - `'deps-changed'`: some dependency's current output differs from `r.deps`.

   If none applies, `t` is `{ kind: 'up-to-date', output: r.output }` and the runner is not called.
4. Otherwise call `runner(t, { inputs, deps })`, where `inputs` maps each input path of `t` to its current hash (in the order of `t`'s `inputs`, each path once) and `deps` maps each dependency to its current output (in the order of `t`'s `deps`).
   - If it returns `output`: `{ kind: 'rebuilt', reason, output, changed }` where `changed` is `true` when there was no record or `output !== r.output`.
   - If it throws `e`: `{ kind: 'failed', error: e }`.

This is **early cutoff**: a target rebuilt with the same output as before does not make its dependants rebuild, because their records hold the dependency outputs they were built against. A dependant compares against its own record, not against whether the dependency was rebuilt.

The report:

- `outcomes`: a `Map` with one entry per closure target, inserted in canonical order.
- `runs`: the ids the runner was called for, in call order.
- `state`: a new `Map` (never `previous` itself, which stays unchanged). For each target of the graph: rebuilt gets the new record `{ output, inputs, deps }` (the runner's context plus its output); up-to-date and skipped keep their previous record if they had one; failed (either way) has no record; targets outside the closure keep their previous record if they had one. Records of ids that are not targets of the graph are dropped.

Write tests in `src/planner.test.ts` (some are there) and run them with `bun test`.
