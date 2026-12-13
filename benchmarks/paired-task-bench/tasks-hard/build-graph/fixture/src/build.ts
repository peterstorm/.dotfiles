import type { Result } from './result.ts';
import type { BuildError, BuildGraph, BuildReport, BuildState, FilePath, Hash, Runner, TargetId } from './types.ts';

/**
 * One incremental build: decides each target of the goals' closure in canonical order,
 * calls the runner only where needed, and returns the outcomes and the new state.
 * Does not mutate `previous`. See prompt.md for every rule.
 */
export const build = (
  graph: BuildGraph,
  previous: BuildState,
  files: ReadonlyMap<FilePath, Hash>,
  runner: Runner,
  goals?: readonly TargetId[],
): Result<BuildReport, BuildError> => {
  throw new Error('not implemented');
};
