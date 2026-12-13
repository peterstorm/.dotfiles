// The build planner's data. The rules that give these values meaning are in prompt.md
// (the task statement); the comments here summarise them.

export type TargetId = string;
/** A source file path, e.g. 'src/a.ts'. */
export type FilePath = string;
/** A content hash. The planner only compares hashes with ===. */
export type Hash = string;

/** One target as the user declares it. `deps` are target ids, `inputs` are source files. */
export type TargetSpec = Readonly<{
  id: TargetId;
  deps: readonly TargetId[];
  inputs: readonly FilePath[];
}>;

/** Why parseGraph refused its input. Only the first problem found is reported. */
export type GraphError =
  | Readonly<{ kind: 'duplicate-target'; id: TargetId }>
  | Readonly<{ kind: 'duplicate-dependency'; target: TargetId; dep: TargetId }>
  | Readonly<{ kind: 'unknown-dependency'; target: TargetId; dep: TargetId }>
  /** The canonical cycle: see prompt.md. `cycle[0]` depends on `cycle[1]`, …, the last on `cycle[0]`. */
  | Readonly<{ kind: 'cycle'; cycle: readonly TargetId[] }>;

/**
 * A validated, acyclic graph; only parseGraph creates one. `targets` holds the specs
 * by id. You may add fields (for example precomputed edges or the canonical order).
 */
export type BuildGraph = Readonly<{
  targets: ReadonlyMap<TargetId, TargetSpec>;
}>;

/** What a target was last built from, and what it produced. */
export type TargetRecord = Readonly<{
  output: Hash;
  /** Each input path → its hash when the target was built. */
  inputs: ReadonlyMap<FilePath, Hash>;
  /** Each dependency → its output when the target was built. */
  deps: ReadonlyMap<TargetId, Hash>;
}>;

/** The records of the last successful build of each target. */
export type BuildState = ReadonlyMap<TargetId, TargetRecord>;

/** What the runner is given: exactly what the new record will hold besides the output. */
export type RunnerContext = Readonly<{
  inputs: ReadonlyMap<FilePath, Hash>;
  deps: ReadonlyMap<TargetId, Hash>;
}>;

/** Builds one target and returns its output hash; throws when the build fails. */
export type Runner = (id: TargetId, context: RunnerContext) => Hash;

export type RebuildReason = 'new' | 'graph-changed' | 'inputs-changed' | 'deps-changed';

/** The error of a target that lists an input missing from the file hashes. */
export type MissingInput = Readonly<{ kind: 'missing-input'; path: FilePath }>;

export type TargetOutcome =
  | Readonly<{ kind: 'rebuilt'; reason: RebuildReason; output: Hash; changed: boolean }>
  | Readonly<{ kind: 'up-to-date'; output: Hash }>
  | Readonly<{ kind: 'failed'; error: unknown }>
  | Readonly<{ kind: 'skipped'; blockedBy: readonly TargetId[] }>;

export type BuildReport = Readonly<{
  /** One entry per target considered, in canonical topological order. */
  outcomes: ReadonlyMap<TargetId, TargetOutcome>;
  /** The targets the runner was called for, in call order. */
  runs: readonly TargetId[];
  /** The state after this build. */
  state: BuildState;
}>;

export type BuildError = Readonly<{ kind: 'unknown-goal'; id: TargetId }>;
