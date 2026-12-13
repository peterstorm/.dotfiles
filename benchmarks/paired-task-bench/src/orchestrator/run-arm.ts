// One arm over its pending episodes: open a sandbox, run the episode, record it, close
// the sandbox. The CLI wires the infra adapters into these ports.
import { err, ok, type Result } from '../../../shared/result.ts';
import type { ChatMessage } from '../domain/episode.ts';
import { type ArmName, type ArmSettings, RUN_SCHEMA, type RunRecord, type Task } from '../domain/model.ts';
import type { Episode } from '../domain/plan.ts';
import type { ChatModel, Clock, Workspace } from '../domain/port.ts';
import { type EpisodeAbort, runEpisode } from './run-episode.ts';

export type DisposableWorkspace = Workspace & Readonly<{ dispose: () => Promise<void> }>;

export type ArmPorts = Readonly<{
  chat: ChatModel;
  clock: Clock;
  now: () => Date;
  openWorkspace: (task: Task) => Promise<Result<DisposableWorkspace, { message: string }>>;
  record: (record: RunRecord) => Promise<void>;
  keepTranscript: (record: RunRecord, transcript: readonly ChatMessage[]) => Promise<void>;
  log: (line: string) => void;
}>;

export type ArmStop = EpisodeAbort | Readonly<{ kind: 'sandbox-failed'; message: string }>;

export type ArmProgress = Readonly<{ recorded: number; passed: number }>;

export const runArm = async (
  arm: ArmName,
  settings: ArmSettings,
  episodes: readonly Episode[],
  ports: ArmPorts,
): Promise<Result<ArmProgress, ArmStop & { progress: ArmProgress }>> => {
  let progress: ArmProgress = { recorded: 0, passed: 0 };
  for (const [index, { task, rep }] of episodes.entries()) {
    const opened = await ports.openWorkspace(task);
    if (!opened.ok) return err({ kind: 'sandbox-failed', message: opened.error.message, progress });
    const startedAt = ports.now().toISOString();
    let outcome: Awaited<ReturnType<typeof runEpisode>>;
    try {
      outcome = await runEpisode(task, { chat: ports.chat, workspace: opened.value, clock: ports.clock });
    } finally {
      await opened.value.dispose();
    }
    if (!outcome.ok) return err({ ...outcome.error, progress });
    const { transcript, ...result } = outcome.value;
    const record: RunRecord = { schema: RUN_SCHEMA, arm, settings, task: task.id, taskDigest: task.digest, rep, startedAt, ...result };
    await ports.record(record);
    await ports.keepTranscript(record, transcript);
    progress = { recorded: progress.recorded + 1, passed: progress.passed + (record.passed ? 1 : 0) };
    ports.log(
      `[${index + 1}/${episodes.length}] ${task.id} rep ${rep}: ${record.passed ? 'PASS' : 'FAIL'} (${record.end.kind}), ` +
        `${(record.wallMs / 1000).toFixed(1)} s, ${record.tally.completionTokens} completion tokens, ${record.tally.steps} steps`,
    );
  }
  return ok(progress);
};
