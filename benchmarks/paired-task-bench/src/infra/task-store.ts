// Tasks on disk: tasks/<id>/{task.json, prompt.md, fixture/, hidden/, solution/}. The
// digest covers everything a model run depends on (task.json, prompt.md, fixture/,
// hidden/) and leaves out the reference solution, which only `validate` reads.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { err, ok, type Result } from '../../../shared/result.ts';
import { parseTask, type Task, type TaskError } from '../domain/model.ts';

const filesUnder = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .sort();
};

// taskDigest: sha256 over the sorted (path, sha256 of content) lines of the task's files.
export const taskDigest = async (taskDir: string): Promise<string> => {
  const files = [
    join(taskDir, 'task.json'),
    join(taskDir, 'prompt.md'),
    ...(await filesUnder(join(taskDir, 'fixture'))),
    ...(await filesUnder(join(taskDir, 'hidden'))),
  ];
  const lines = await Promise.all(
    files.map(async (f) => `${createHash('sha256').update(await readFile(f)).digest('hex')}  ${relative(taskDir, f)}`),
  );
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
};

export type LoadedTask = Readonly<{ task: Task; dir: string }>;

export const loadTasks = async (tasksDir: string, only: ReadonlySet<string> | null): Promise<Result<readonly LoadedTask[], TaskError>> => {
  const dirs = (await readdir(tasksDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && (only === null || only.has(e.name)))
    .map((e) => e.name)
    .sort();
  const loaded: LoadedTask[] = [];
  for (const name of dirs) {
    const dir = join(tasksDir, name);
    let raw: unknown;
    let prompt: string;
    try {
      raw = JSON.parse(await readFile(join(dir, 'task.json'), 'utf8'));
      prompt = await readFile(join(dir, 'prompt.md'), 'utf8');
    } catch (e) {
      return err({ kind: 'invalid-task', task: name, issues: [e instanceof Error ? e.message : String(e)] });
    }
    const parsed = parseTask(raw, prompt, await taskDigest(dir), name);
    if (!parsed.ok) return parsed;
    loaded.push({ task: parsed.value, dir });
  }
  const missing = only === null ? [] : [...only].filter((id) => !dirs.includes(id));
  if (missing.length > 0) return err({ kind: 'invalid-task', task: missing.join(','), issues: ['no such task'] });
  return ok(loaded);
};
