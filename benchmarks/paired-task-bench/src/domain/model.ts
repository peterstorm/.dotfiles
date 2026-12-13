// The benchmark's domain: a Task, an Arm that attempts it, and the Run record one
// attempt leaves. Wire data (task.json, results JSONL) is parsed here, never cast.
import { z } from 'zod';
import { err, ok, type Result } from '../../../shared/result.ts';

export type TaskId = string & { readonly __brand: 'TaskId' };
export type ArmName = string & { readonly __brand: 'ArmName' };

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

// task.json, beside the task's prompt.md, fixture/ and hidden/.
export const taskFileSchema = z
  .object({
    id: slug,
    title: z.string().min(1),
    // Model turns before the episode ends unfinished.
    maxSteps: z.number().int().min(1).max(200),
    // Generated tokens (reasoning included) before the episode ends unfinished.
    maxCompletionTokens: z.number().int().min(1024).max(2_000_000),
    // Wall-clock budget for the whole episode, model and tools.
    timeoutSeconds: z.number().int().min(10).max(14_400),
    // argv run in the sandbox after hidden/ is copied to __hidden__/; exit 0 passes.
    check: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type Task = Readonly<{
  id: TaskId;
  // sha256 over task.json, prompt.md, fixture/ and hidden/ (computed by the loader).
  digest: string;
  title: string;
  maxSteps: number;
  maxCompletionTokens: number;
  timeoutSeconds: number;
  check: readonly string[];
  prompt: string;
}>;

export type TaskError = { kind: 'invalid-task'; task: string; issues: readonly string[] };

// parseTask: task.json's content, its prompt and the digest of its files as a Task.
// DIRNAME is the task's directory name, which must equal its id.
export const parseTask = (raw: unknown, prompt: string, digest: string, dirname: string): Result<Task, TaskError> => {
  const parsed = taskFileSchema.safeParse(raw);
  if (!parsed.success) return err({ kind: 'invalid-task', task: dirname, issues: parsed.error.issues.map((i) => i.message) });
  const issues = [
    ...(prompt.trim() === '' ? ['prompt.md is empty'] : []),
    ...(parsed.data.id === dirname ? [] : [`id '${parsed.data.id}' differs from its directory`]),
    ...(sha256Hex.safeParse(digest).success ? [] : ['digest is not a sha256']),
  ];
  if (issues.length > 0) return err({ kind: 'invalid-task', task: dirname, issues });
  return ok({ ...parsed.data, id: parsed.data.id as TaskId, digest, prompt });
};

export type ArmError = { kind: 'invalid-arm'; issues: readonly string[] };

export const parseArmName = (raw: string): Result<ArmName, ArmError> =>
  slug.safeParse(raw).success ? ok(raw as ArmName) : err({ kind: 'invalid-arm', issues: [`arm '${raw}' is not a lowercase slug`] });

// How an arm asks: the same for every run of the arm, or its runs are not one arm.
// null leaves the parameter to the server's default.
export const armSettingsSchema = z
  .object({
    model: z.string().min(1),
    temperature: z.number().min(0).max(2).nullable(),
    topP: z.number().gt(0).max(1).nullable(),
    // Extra request body fields (e.g. chat_template_kwargs), as canonical JSON.
    extraBody: z.string(),
  })
  .strict();
export type ArmSettings = Readonly<z.infer<typeof armSettingsSchema>>;

// sameSettings: whether two runs asked the same way.
export const sameSettings = (x: ArmSettings, y: ArmSettings): boolean =>
  x.model === y.model && x.temperature === y.temperature && x.topP === y.topP && x.extraBody === y.extraBody;

// Why an episode stopped. Only `finished` means the model said it was done; the
// check runs after every ending, so a run cut short can still pass.
export const episodeEndSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('finished') }),
  z.object({ kind: z.literal('step-limit') }),
  z.object({ kind: z.literal('token-limit') }),
  z.object({ kind: z.literal('time-limit') }),
  z.object({ kind: z.literal('model-error'), message: z.string() }),
]);
export type EpisodeEnd = z.infer<typeof episodeEndSchema>;

// What one episode cost, summed over its model turns and tool calls.
export const tallySchema = z
  .object({
    steps: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    brokenToolCalls: z.number().int().nonnegative(),
    promptTokens: z.number().int().nonnegative(),
    completionTokens: z.number().int().nonnegative(),
    // null when the server does not report reasoning tokens separately.
    reasoningTokens: z.number().int().nonnegative().nullable(),
    modelMs: z.number().nonnegative(),
    toolMs: z.number().nonnegative(),
  })
  .strict();
export type Tally = Readonly<z.infer<typeof tallySchema>>;

export const emptyTally: Tally = {
  steps: 0,
  toolCalls: 0,
  brokenToolCalls: 0,
  promptTokens: 0,
  completionTokens: 0,
  reasoningTokens: null,
  modelMs: 0,
  toolMs: 0,
};

export const RUN_SCHEMA = 'paired-task-bench/run@1';

export const runRecordSchema = z
  .object({
    schema: z.literal(RUN_SCHEMA),
    arm: slug,
    settings: armSettingsSchema,
    task: slug,
    // sha256 over the task's files: a changed task never pairs with runs of the old one.
    taskDigest: sha256Hex,
    rep: z.number().int().nonnegative(),
    startedAt: z.iso.datetime(),
    end: episodeEndSchema,
    passed: z.boolean(),
    checkExit: z.number().int(),
    checkTail: z.string(),
    tally: tallySchema,
    wallMs: z.number().nonnegative(),
  })
  .strict();

export type RunRecord = Readonly<
  Omit<z.infer<typeof runRecordSchema>, 'arm' | 'task' | 'tally'> & { arm: ArmName; task: TaskId; tally: Tally }
>;

// episodeKey: the identity of one episode within an arm, the unit runs pair on.
export const episodeKey = (task: string, rep: number): string => `${task}\u0000${rep}`;

export type RecordError = { kind: 'invalid-record'; line: number; issues: readonly string[] };

// parseRunRecords: every non-blank JSONL line as a RunRecord, or the first bad line.
export const parseRunRecords = (jsonl: string): Result<readonly RunRecord[], RecordError> => {
  const records: RunRecord[] = [];
  for (const [index, line] of jsonl.split('\n').entries()) {
    if (line.trim() === '') continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return err({ kind: 'invalid-record', line: index + 1, issues: ['not JSON'] });
    }
    const parsed = runRecordSchema.safeParse(raw);
    if (!parsed.success) {
      return err({ kind: 'invalid-record', line: index + 1, issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    }
    records.push({ ...parsed.data, arm: parsed.data.arm as ArmName, task: parsed.data.task as TaskId });
  }
  return ok(records);
};
