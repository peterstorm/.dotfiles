// The Workspace port over a host directory and a Docker container: the episode's copy
// of the task fixture is bind-mounted at /work in a pinned Bun image with no network,
// running as the invoking user. File tools act on the host copy and refuse any path
// that passes through a symbolic link (the model can create one with `run`); commands
// run inside the container.
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { err, ok, type Result } from '../../../shared/result.ts';
import type { CommandOutput } from '../domain/episode.ts';
import type { Workspace, WorkspaceError } from '../domain/port.ts';
import { HIDDEN_DIR, type SandboxPath } from '../domain/sandbox-path.ts';

// oven/bun 1.4.4 (Debian), by digest.
export const SANDBOX_IMAGE = 'oven/bun@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d';
// What one command may print before the rest is dropped (the model sees a clip of it).
const OUTPUT_CAP_BYTES = 1_000_000;
const CHECK_TIMEOUT_S = 300;
const LIST_SKIP = new Set(['node_modules', '.git', HIDDEN_DIR]);
const LIST_MAX = 2_000;

const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null;

// throughSymlink: whether any existing component of PATH below ROOT is a symbolic link.
const throughSymlink = async (root: string, path: SandboxPath): Promise<boolean> => {
  let at = root;
  for (const part of path.split('/')) {
    if (part === '.') continue;
    at = join(at, part);
    const stat = await lstat(at).catch(() => null);
    if (stat === null) return false;
    if (stat.isSymbolicLink()) return true;
  }
  return false;
};

const readCapped = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    if (size < OUTPUT_CAP_BYTES) chunks.push(chunk.subarray(0, OUTPUT_CAP_BYTES - size));
    size += chunk.length;
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  return size > OUTPUT_CAP_BYTES ? `${text}\n[… output beyond ${OUTPUT_CAP_BYTES} bytes dropped …]` : text;
};

// spawn: ARGV on the host, stdout and stderr merged by the shell inside, killed after
// HOST_TIMEOUT_S as a backstop to the in-container `timeout`.
const spawn = async (argv: readonly string[], hostTimeoutS: number): Promise<{ exitCode: number; output: string }> => {
  const child = Bun.spawn([...argv], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', timeout: hostTimeoutS * 1000 });
  const [out, errText] = await Promise.all([readCapped(child.stdout), readCapped(child.stderr)]);
  const exitCode = await child.exited;
  return { exitCode, output: errText === '' ? out : `${out}${errText}` };
};

export type DockerWorkspace = Workspace & Readonly<{ root: string; dispose: () => Promise<void> }>;

export type WorkspaceSetupError = { kind: 'docker'; message: string };

// startContainer: the sandbox container over ROOT, idle until commands are exec'd into it.
const startContainer = async (root: string, name: string): Promise<Result<void, WorkspaceSetupError>> => {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const started = await spawn(
    [
      'docker', 'run', '-d', '--rm', '--name', name,
      '--network', 'none', '--user', `${uid}:${gid}`, '-e', 'HOME=/tmp', '-e', 'BUN_INSTALL_CACHE_DIR=/tmp/bun-cache',
      '--memory', '4g', '--memory-swap', '4g', '--pids-limit', '512', '--cpus', '4', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '-v', `${root}:/work`, '-w', '/work',
      SANDBOX_IMAGE, 'sleep', 'infinity',
    ],
    120,
  );
  return started.exitCode === 0 ? ok(undefined) : err({ kind: 'docker', message: started.output.trim() });
};

// fileTools: the file half of the port, acting on the host copy under ROOT.
const fileTools = (root: string): Pick<Workspace, 'read' | 'write' | 'list'> => {
  const fileAt = async (path: SandboxPath): Promise<Result<string, WorkspaceError>> =>
    (await throughSymlink(root, path)) ? err({ kind: 'escapes', path }) : ok(join(root, path));
  return {
    read: async (path) => {
      const at = await fileAt(path);
      if (!at.ok) return at;
      const stat = await lstat(at.value).catch(() => null);
      if (stat === null) return err({ kind: 'not-found', path });
      if (!stat.isFile()) return err({ kind: 'not-a-file', path });
      return ok(await readFile(at.value, 'utf8'));
    },
    write: async (path, content) => {
      const at = await fileAt(path);
      if (!at.ok) return at;
      const stat = await lstat(at.value).catch(() => null);
      if (stat !== null && !stat.isFile()) return err({ kind: 'not-a-file', path });
      await mkdir(dirname(at.value), { recursive: true });
      await writeFile(at.value, content, 'utf8');
      return ok(undefined);
    },
    list: async (path) => {
      const at = await fileAt(path);
      if (!at.ok) return at;
      if (!(await exists(at.value))) return err({ kind: 'not-found', path });
      const found: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of (await readdir(dir, { withFileTypes: true })).sort((x, y) => (x.name < y.name ? -1 : 1))) {
          if (found.length >= LIST_MAX || LIST_SKIP.has(entry.name)) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else found.push(relative(root, full));
        }
      };
      await walk(at.value);
      return ok(found.length >= LIST_MAX ? [...found, `[… listing stopped at ${LIST_MAX} files …]`] : found);
    },
  };
};

// openWorkspace: a fresh sandbox holding TASK_DIR's fixture (then OVERLAY_DIR's files,
// when given: validate uses it to lay the reference solution over the fixture).
export const openWorkspace = async (
  taskDir: string,
  checkArgv: readonly string[],
  overlayDir: string | null,
): Promise<Result<DockerWorkspace, WorkspaceSetupError>> => {
  const root = await mkdtemp(join(tmpdir(), 'paired-task-bench-'));
  await cp(join(taskDir, 'fixture'), root, { recursive: true });
  if (overlayDir !== null) await cp(overlayDir, root, { recursive: true, force: true });
  const name = `ptb-${root.split('-').pop()?.toLowerCase() ?? 'x'}-${process.pid}`;
  const started = await startContainer(root, name);
  if (!started.ok) {
    await rm(root, { recursive: true, force: true });
    return started;
  }
  const exec = async (argv: readonly string[], timeoutS: number): Promise<CommandOutput> => {
    const result = await spawn(['docker', 'exec', name, 'timeout', '-k', '5', String(timeoutS), ...argv], timeoutS + 30);
    return { exitCode: result.exitCode, output: result.output, timedOut: result.exitCode === 124 || result.exitCode === 137 };
  };
  return ok({
    root,
    ...fileTools(root),
    run: (command, timeoutS) => exec(['bash', '-c', `exec 2>&1\n${command}`], timeoutS),
    check: async () => {
      const hidden = join(root, HIDDEN_DIR);
      await rm(hidden, { recursive: true, force: true });
      await cp(join(taskDir, 'hidden'), hidden, { recursive: true });
      return exec(['bash', '-c', 'exec 2>&1\nexec "$@"', 'check', ...checkArgv], CHECK_TIMEOUT_S);
    },
    dispose: async () => {
      await spawn(['docker', 'rm', '-f', name], 60);
      await rm(root, { recursive: true, force: true });
    },
  });
};
