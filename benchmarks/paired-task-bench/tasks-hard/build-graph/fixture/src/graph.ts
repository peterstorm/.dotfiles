import type { Result } from './result.ts';
import type { BuildGraph, FilePath, GraphError, TargetId, TargetSpec } from './types.ts';

/** Validates the specs and returns the graph, or the first problem (see prompt.md). */
export const parseGraph = (specs: readonly TargetSpec[]): Result<BuildGraph, GraphError> => {
  throw new Error('not implemented');
};

/** Every target, dependencies before dependants, smallest ready id first. */
export const topologicalOrder = (graph: BuildGraph): readonly TargetId[] => {
  throw new Error('not implemented');
};

/** Targets with a changed input, and everything that depends on them, in canonical order. */
export const affectedBy = (graph: BuildGraph, changed: Iterable<FilePath>): readonly TargetId[] => {
  throw new Error('not implemented');
};
