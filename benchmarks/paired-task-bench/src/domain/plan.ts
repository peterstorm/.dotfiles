// Which episodes an arm still owes: the run command is resumable and idempotent, so a
// (task, rep) the results file already holds for this arm is never run again.
import { err, ok, type Result } from '../../../shared/result.ts';
import { type ArmName, type ArmSettings, episodeKey, type RunRecord, sameSettings, type Task } from './model.ts';

export type Episode = Readonly<{ task: Task; rep: number }>;

export type PlanError =
  | { kind: 'settings-changed'; arm: ArmName; recorded: ArmSettings; requested: ArmSettings }
  | { kind: 'task-changed'; arm: ArmName; task: string };

// pendingEpisodes: every (task, rep < REPS) ARM has no record of, repetitions
// interleaved (rep 0 of every task before rep 1 of any) so an interrupted run still
// covers every task. Refuses when the arm's earlier runs asked differently or saw
// another version of a task, so one arm name never mixes two configurations.
export const pendingEpisodes = (
  tasks: readonly Task[],
  reps: number,
  arm: ArmName,
  settings: ArmSettings,
  records: readonly RunRecord[],
): Result<readonly Episode[], PlanError> => {
  const own = records.filter((r) => r.arm === arm);
  const changed = own.find((r) => !sameSettings(r.settings, settings));
  if (changed !== undefined) return err({ kind: 'settings-changed', arm, recorded: changed.settings, requested: settings });
  const digests = new Map(tasks.map((t) => [t.id, t.digest]));
  const stale = own.find((r) => digests.has(r.task) && digests.get(r.task) !== r.taskDigest);
  if (stale !== undefined) return err({ kind: 'task-changed', arm, task: stale.task });
  const done = new Set(own.map((r) => episodeKey(r.task, r.rep)));
  const pending: Episode[] = [];
  for (let rep = 0; rep < reps; rep += 1) {
    for (const task of tasks) if (!done.has(episodeKey(task.id, rep))) pending.push({ task, rep });
  }
  return ok(pending);
};
