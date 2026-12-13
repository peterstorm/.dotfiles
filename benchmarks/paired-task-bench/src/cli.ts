// The outermost shell: parse the command line, wire the infra adapters into the
// orchestrators, print. Usage in README.md.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { ok } from '../../shared/result.ts';
import { compare, describeCompareError } from './domain/compare.ts';
import { type ArmName, type ArmSettings, armSettingsSchema, parseArmName, type Task } from './domain/model.ts';
import { type Episode, pendingEpisodes } from './domain/plan.ts';
import { renderReport } from './domain/report.ts';
import { mulberry32 } from './domain/stats.ts';
import { openWorkspace } from './infra/docker-workspace.ts';
import { openAiChat } from './infra/openai-chat.ts';
import { appendRecord, lockResults, readRecords } from './infra/results-file.ts';
import { type LoadedTask, loadTasks } from './infra/task-store.ts';
import { runArm } from './orchestrator/run-arm.ts';
import { validateTask } from './orchestrator/validate-tasks.ts';

const PACKAGE = resolve(import.meta.dir, '..');
const DEFAULT_TASKS = join(PACKAGE, 'tasks');
const DEFAULT_RESULTS = join(PACKAGE, 'results', 'runs.jsonl');
const DEFAULT_BASE_URL = 'http://192.168.0.80:8000/v1';
const DEFAULT_KEY_FILE = join(homedir(), '.config', 'ds4-flash', 'api-key');

const USAGE = `usage:
  bun src/cli.ts validate [--tasks DIR] [--only ID,ID]
  bun src/cli.ts run --arm NAME --model ID [--base-url URL] [--api-key-file F | --no-api-key]
                     [--temperature T] [--top-p P] [--extra-body JSON] [--reps N]
                     [--tasks DIR] [--only ID,ID] [--results FILE]
  bun src/cli.ts report --a NAME --b NAME [--results FILE] [--out FILE] [--seed N]`;

// The CLI's output channel: reports and progress are its product, not diagnostics.
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

class UsageError extends Error {}

const fail = (message: string): never => {
  throw new UsageError(message);
};

const commonOptions = {
  tasks: { type: 'string' },
  only: { type: 'string' },
  results: { type: 'string' },
} as const;

const tasksFrom = async (values: { tasks?: string | undefined; only?: string | undefined }): Promise<readonly LoadedTask[]> => {
  const only = values.only === undefined ? null : new Set(values.only.split(',').filter((s) => s !== ''));
  const loaded = await loadTasks(resolve(values.tasks ?? DEFAULT_TASKS), only);
  if (!loaded.ok) return fail(`task ${loaded.error.task}: ${loaded.error.issues.join('; ')}`);
  if (loaded.value.length === 0) return fail('no tasks');
  return loaded.value;
};

const dirOf = (tasks: readonly LoadedTask[], task: Task): string =>
  tasks.find((t) => t.task.id === task.id)?.dir ?? fail(`unknown task ${task.id}`);

const validate = async (argv: string[]): Promise<number> => {
  const { values } = parseArgs({ args: argv, options: commonOptions, strict: true });
  const tasks = await tasksFrom(values);
  let bad = 0;
  for (const { task, dir } of tasks) {
    const verdict = await validateTask(task, {
      openSandbox: (t, withSolution) => openWorkspace(dir, t.check, withSolution ? join(dir, 'solution') : null),
    });
    const good = verdict.fixtureFails && verdict.solutionPasses;
    if (!good) bad += 1;
    say(
      `${good ? 'OK  ' : 'BAD '} ${task.id}: fixture ${verdict.fixtureFails ? 'fails' : 'PASSES'}, solution ${verdict.solutionPasses ? 'passes' : 'FAILS'}`,
    );
    if (!good) say(verdict.detail.replace(/^/gm, '     '));
  }
  say(bad === 0 ? `all ${tasks.length} tasks discriminate` : `${bad} of ${tasks.length} tasks do not discriminate`);
  return bad === 0 ? 0 : 1;
};

const numberOption = (raw: string | undefined, name: string): number | null => {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fail(`--${name} must be a number`);
};

const runOptions = {
  ...commonOptions,
  arm: { type: 'string' },
  model: { type: 'string' },
  'base-url': { type: 'string' },
  'api-key-file': { type: 'string' },
  'no-api-key': { type: 'boolean' },
  temperature: { type: 'string' },
  'top-p': { type: 'string' },
  'extra-body': { type: 'string' },
  reps: { type: 'string' },
} as const;

type RunOptions = Readonly<{
  arm: ArmName;
  settings: ArmSettings;
  reps: number;
  baseUrl: string;
  // null sends no Authorization header (--no-api-key).
  apiKeyFile: string | null;
  tasks: { tasks?: string | undefined; only?: string | undefined };
  resultsPath: string;
}>;

// canonicalExtraBody: --extra-body parsed as a JSON object, keys sorted, so the same
// fields always give the same arm settings.
const canonicalExtraBody = (raw: string | undefined): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? '{}');
  } catch {
    return fail('--extra-body is not valid JSON');
  }
  const object = z.record(z.string(), z.unknown()).safeParse(parsed);
  if (!object.success) return fail('--extra-body must be a JSON object');
  return JSON.stringify(Object.fromEntries(Object.entries(object.data).sort(([x], [y]) => (x < y ? -1 : 1))));
};

const parseRunOptions = (argv: string[]): RunOptions => {
  const { values } = parseArgs({ args: argv, options: runOptions, strict: true });
  const arm = parseArmName(values.arm ?? fail('--arm is required'));
  if (!arm.ok) return fail(arm.error.issues.join('; '));
  const settings = armSettingsSchema.safeParse({
    model: values.model ?? fail('--model is required'),
    temperature: numberOption(values.temperature, 'temperature'),
    topP: numberOption(values['top-p'], 'top-p'),
    extraBody: canonicalExtraBody(values['extra-body']),
  });
  if (!settings.success) return fail(settings.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const reps = numberOption(values.reps, 'reps') ?? 3;
  if (!Number.isInteger(reps) || reps < 1 || reps > 50) return fail('--reps must be a whole number from 1 to 50');
  return {
    arm: arm.value,
    settings: settings.data,
    reps,
    baseUrl: values['base-url'] ?? DEFAULT_BASE_URL,
    apiKeyFile: values['no-api-key'] === true ? null : (values['api-key-file'] ?? DEFAULT_KEY_FILE),
    tasks: values,
    resultsPath: resolve(values.results ?? DEFAULT_RESULTS),
  };
};

// pendingFor: the episodes OPTIONS still owes, given the results file's records.
const pendingFor = async (options: RunOptions, tasks: readonly LoadedTask[]): Promise<readonly Episode[]> => {
  const records = await readRecords(options.resultsPath);
  if (!records.ok) return fail(`${options.resultsPath}:${records.error.line}: ${records.error.issues.join('; ')}`);
  const pending = pendingEpisodes(
    tasks.map((t) => t.task),
    options.reps,
    options.arm,
    options.settings,
    records.value,
  );
  if (pending.ok) return pending.value;
  return fail(
    pending.error.kind === 'settings-changed'
      ? `arm '${options.arm}' already ran with ${JSON.stringify(pending.error.recorded)}; use a new arm name for new settings`
      : `task ${pending.error.task} changed since arm '${options.arm}' ran it; use a new results file`,
  );
};

// What an interrupted run must still undo: the open sandbox (a container and a temp
// directory) and the results lock. On SIGINT or SIGTERM these run and the process exits
// 128 + the signal's number; a second signal while they run kills it outright. The
// interrupted episode is not recorded, so the same command resumes.
type SignalCleanups = Readonly<{ add: (cleanup: () => Promise<void>) => () => void; uninstall: () => void }>;

const SIGNALS = { SIGINT: 2, SIGTERM: 15 } as const;

const cleanupOnSignal = (): SignalCleanups => {
  const cleanups = new Set<() => Promise<void>>();
  const uninstalls = Object.entries(SIGNALS).map(([name, number]) => {
    const handler = (): void => {
      process.stderr.write(`${name}: cleaning up; the interrupted episode was not recorded, run the same command to resume\n`);
      void Promise.allSettled([...cleanups].map((cleanup) => cleanup())).then(() => process.exit(128 + number));
    };
    process.once(name, handler);
    return () => process.off(name, handler);
  });
  return {
    add: (cleanup) => {
      cleanups.add(cleanup);
      return () => cleanups.delete(cleanup);
    },
    uninstall: () => {
      for (const uninstall of uninstalls) uninstall();
    },
  };
};

// tracked: a sandbox whose dispose a signal runs until the arm disposes of it itself.
const tracked = async (signals: SignalCleanups, opening: ReturnType<typeof openWorkspace>): ReturnType<typeof openWorkspace> => {
  const opened = await opening;
  if (!opened.ok) return opened;
  const forget = signals.add(opened.value.dispose);
  return ok({
    ...opened.value,
    dispose: async () => {
      forget();
      await opened.value.dispose();
    },
  });
};

const run = async (argv: string[]): Promise<number> => {
  const options = parseRunOptions(argv);
  const apiKey = options.apiKeyFile === null ? null : (await readFile(options.apiKeyFile, 'utf8')).trim();
  const tasks = await tasksFrom(options.tasks);
  const { arm, settings, resultsPath } = options;
  const lock = await lockResults(resultsPath);
  if (!lock.ok) return fail(`${lock.error.lockPath} is held by pid ${lock.error.holder}; remove it if that process is gone`);
  const signals = cleanupOnSignal();
  signals.add(lock.value);
  try {
    const pending = await pendingFor(options, tasks);
    say(`arm ${arm}: ${pending.length} episodes pending (${tasks.length} tasks × ${options.reps} reps)`);
    const transcripts = join(dirname(resultsPath), 'transcripts', arm);
    await mkdir(transcripts, { recursive: true });
    const result = await runArm(arm, settings, pending, {
      chat: openAiChat({ baseUrl: options.baseUrl, apiKey }, settings),
      clock: () => performance.now(),
      now: () => new Date(),
      openWorkspace: (task) => tracked(signals, openWorkspace(dirOf(tasks, task), task.check, null)),
      record: (record) => appendRecord(resultsPath, record),
      keepTranscript: (record, transcript) =>
        writeFile(join(transcripts, `${record.task}-${record.rep}.json`), `${JSON.stringify({ record, transcript }, null, 2)}\n`),
      log: say,
    });
    if (!result.ok) {
      console.error(
        `stopped after ${result.error.progress.recorded} episodes: ${result.error.kind}: ${result.error.message}. ` +
          'Nothing was recorded for the interrupted episode; run the same command again to resume.',
      );
      return 2;
    }
    say(`recorded ${result.value.recorded} episodes, ${result.value.passed} passed → ${resultsPath}`);
    return 0;
  } finally {
    signals.uninstall();
    await lock.value();
  }
};

const report = async (argv: string[]): Promise<number> => {
  const { values } = parseArgs({
    args: argv,
    options: { results: { type: 'string' }, a: { type: 'string' }, b: { type: 'string' }, out: { type: 'string' }, seed: { type: 'string' } },
    strict: true,
  });
  const a = parseArmName(values.a ?? fail('--a is required'));
  const b = parseArmName(values.b ?? fail('--b is required'));
  if (!a.ok) return fail(a.error.issues.join('; '));
  if (!b.ok) return fail(b.error.issues.join('; '));
  const resultsPath = resolve(values.results ?? DEFAULT_RESULTS);
  const records = await readRecords(resultsPath);
  if (!records.ok) return fail(`${resultsPath}:${records.error.line}: ${records.error.issues.join('; ')}`);
  const comparison = compare(records.value, a.value, b.value, mulberry32(numberOption(values.seed, 'seed') ?? 20261213));
  if (!comparison.ok) return fail(describeCompareError(comparison.error));
  const markdown = renderReport(comparison.value);
  if (values.out !== undefined) await writeFile(values.out, markdown);
  say(markdown);
  return 0;
};

const COMMANDS: Readonly<Record<string, (argv: string[]) => Promise<number>>> = { validate, run, report };

const main = async (argv: string[]): Promise<number> => {
  const [name, ...rest] = argv;
  const command = name !== undefined && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) {
    console.error(USAGE);
    return 64;
  }
  try {
    return await command(rest);
  } catch (e) {
    if (e instanceof UsageError || (e instanceof TypeError && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS'))) {
      console.error(`error: ${e.message}\n${USAGE}`);
      return 64;
    }
    throw e;
  }
};

process.exit(await main(process.argv.slice(2)));
