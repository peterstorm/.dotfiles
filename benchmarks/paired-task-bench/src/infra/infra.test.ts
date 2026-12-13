// The adapters at their real boundaries: the OpenAI wire shape, the Docker sandbox, and
// the whole CLI against a scripted OpenAI-compatible server. Needs Docker and the pinned
// sandbox image (`docker pull` it once); no GPU, no model, no network inside the sandbox.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { $ } from 'bun';
import { appendFile, cp, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SandboxPath } from '../domain/sandbox-path.ts';
import { type DockerWorkspace, openWorkspace } from './docker-workspace.ts';
import { openAiChat, parseReply, toWire, transportError } from './openai-chat.ts';
import { taskDigest } from './task-store.ts';

const PACKAGE = resolve(import.meta.dir, '../..');
const TASK = join(PACKAGE, 'tasks', 'duration-parse');
const p = (s: string) => s as SandboxPath;
const exists = (path: string): Promise<boolean> => stat(path).then(
  () => true,
  () => false,
);
// What the scripted solver runs after writing its code: the result is in the transcript.
const PROBE = `bun -e "import { parseDuration } from './src/duration.ts'; console.log(JSON.stringify(parseDuration('1h30m')))"`;

describe('OpenAI wire', () => {
  test('parseReply reads content, reasoning, tool calls and usage', () => {
    const r = parseReply(
      {
        choices: [
          {
            message: {
              content: null,
              reasoning_content: 'hmm',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run', arguments: '{"command":"ls"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } },
      },
      12,
    );
    expect(r).toEqual({
      ok: true,
      value: {
        content: null,
        reasoning: 'hmm',
        toolCalls: [{ id: 'c1', name: 'run', arguments: '{"command":"ls"}' }],
        usage: { promptTokens: 10, completionTokens: 20, reasoningTokens: 5 },
        ms: 12,
      },
    });
  });
  test('a reply without usage cannot be measured and is refused', () => {
    const r = parseReply({ choices: [{ message: { content: 'hi' } }] }, 1);
    expect(r.ok ? null : r.error.kind).toBe('invalid-response');
  });
  test('toWire sends reasoning back and omits empty tool_calls', () => {
    expect(toWire({ role: 'assistant', content: 'x', reasoning: null, toolCalls: [] })).toEqual({ role: 'assistant', content: 'x' });
    expect(toWire({ role: 'assistant', content: null, reasoning: 'r', toolCalls: [{ id: 'a', name: 'run', arguments: '{}' }] })).toEqual({
      role: 'assistant',
      content: null,
      reasoning_content: 'r',
      tool_calls: [{ id: 'a', type: 'function', function: { name: 'run', arguments: '{}' } }],
    });
    expect(toWire({ role: 'tool', toolCallId: 'a', content: 'out' })).toEqual({ role: 'tool', tool_call_id: 'a', content: 'out' });
  });
  test('openAiChat maps a refused connection to a network error', async () => {
    const chat = openAiChat({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: null }, { model: 'm', temperature: null, topP: null, extraBody: '{}' });
    const r = await chat([{ role: 'user', content: 'x' }], { maxTokens: 10, timeoutMs: 5_000 });
    expect(r.ok ? null : r.error.kind).toBe('network');
  });
  test('only the episode deadline makes a timeout; a runtime timer before it is a network failure', () => {
    const bunIdle = new DOMException('The operation timed out.', 'TimeoutError');
    expect(transportError(bunIdle, false)).toEqual({ kind: 'network', message: 'TimeoutError: The operation timed out.' });
    expect(transportError(bunIdle, true)).toEqual({ kind: 'timeout' });
    expect(transportError(new TypeError('socket closed'), false)).toEqual({ kind: 'network', message: 'TypeError: socket closed' });
  });
  test('openAiChat reports a timeout when its deadline passes mid-request', async () => {
    const slow = Bun.serve({ port: 0, fetch: async () => { await Bun.sleep(5_000); return new Response('{}'); } });
    try {
      const chat = openAiChat({ baseUrl: `http://127.0.0.1:${slow.port}/v1`, apiKey: null }, { model: 'm', temperature: null, topP: null, extraBody: '{}' });
      const r = await chat([{ role: 'user', content: 'x' }], { maxTokens: 10, timeoutMs: 300 });
      expect(r.ok ? null : r.error).toEqual({ kind: 'timeout' });
    } finally {
      slow.stop(true);
    }
  });
});

describe('Docker workspace', () => {
  let ws: DockerWorkspace;
  beforeAll(async () => {
    const opened = await openWorkspace(TASK, ['bun', 'test', './__hidden__/'], null);
    if (!opened.ok) throw new Error(opened.error.message);
    ws = opened.value;
  });
  afterAll(async () => ws?.dispose());

  test('reads, writes and lists the fixture', async () => {
    expect(await ws.list(p('.'))).toEqual({ ok: true, value: ['package.json', 'src/duration.ts'] });
    expect(await ws.write(p('notes/new.txt'), 'hi')).toEqual({ ok: true, value: undefined });
    expect(await ws.read(p('notes/new.txt'))).toEqual({ ok: true, value: 'hi' });
    expect(await ws.read(p('missing.txt'))).toEqual({ ok: false, error: { kind: 'not-found', path: p('missing.txt') } });
    expect(await ws.read(p('src'))).toEqual({ ok: false, error: { kind: 'not-a-file', path: p('src') } });
  });
  test('runs commands in the sandbox without network, as the invoking user', async () => {
    const id = await ws.run('id -u; pwd; bun --version', 30);
    expect(id.exitCode).toBe(0);
    expect(id.output.split('\n').slice(0, 2)).toEqual([String(process.getuid?.()), '/work']);
    const net = await ws.run('bun -e "await fetch(\'http://1.1.1.1\')"', 30);
    expect(net.exitCode).not.toBe(0);
    const stderr = await ws.run('echo out; echo err >&2; exit 3', 30);
    expect(stderr).toEqual({ exitCode: 3, output: 'out\nerr\n', timedOut: false });
  });
  test('a command that overruns is killed and reported', async () => {
    const slow = await ws.run('sleep 30', 2);
    expect(slow.timedOut).toBe(true);
  });
  test('refuses a path through a symbolic link the model created', async () => {
    await symlink('/etc', join(ws.root, 'etc-link'));
    expect(await ws.read(p('etc-link/hostname'))).toEqual({ ok: false, error: { kind: 'escapes', path: p('etc-link/hostname') } });
    expect((await ws.write(p('etc-link/x'), 'x')).ok).toBe(false);
  });
  test('the check copies the hidden tests in and fails the untouched fixture', async () => {
    const check = await ws.check();
    expect(check.exitCode).not.toBe(0);
    expect(check.output).toContain('duration.hidden.test.ts');
  });
});

test('taskDigest changes when a hidden test changes and ignores the solution', async () => {
  const copy = await mkdtemp(join(tmpdir(), 'ptb-digest-'));
  try {
    await cp(TASK, copy, { recursive: true });
    const before = await taskDigest(copy);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(before).toBe(await taskDigest(TASK));
    await appendFile(join(copy, 'solution', 'src', 'duration.ts'), '\n// edited\n');
    expect(await taskDigest(copy)).toBe(before);
    await appendFile(join(copy, 'hidden', 'duration.hidden.test.ts'), '\n// edited\n');
    expect(await taskDigest(copy)).not.toBe(before);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

describe('the CLI end to end against a scripted model', () => {
  let dir: string;
  let server: ReturnType<typeof Bun.serve>;
  const requests: Array<Record<string, unknown>> = [];
  const authHeaders: Array<string | null> = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ptb-e2e-'));
    const solution = await readFile(join(TASK, 'solution', 'src', 'duration.ts'), 'utf8');
    const usage = { prompt_tokens: 100, completion_tokens: 50 };
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const body = (await req.json()) as { model: string; messages: Array<{ role: string }> };
        requests.push(body as never);
        authHeaders.push(req.headers.get('authorization'));
        // "sleeper" never answers in time: the episode is in flight when the test signals.
        if (body.model === 'sleeper') await Bun.sleep(60_000);
        const assistantTurns = body.messages.filter((m) => m.role === 'assistant').length;
        const call = (name: string, args: unknown) => ({ id: `c${assistantTurns}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
        // "solver" writes the reference solution, probes it, then stops; "quitter" stops at once.
        const script =
          body.model === 'solver'
            ? [
                { content: null, tool_calls: [call('write_file', { path: 'src/duration.ts', content: solution })] },
                { content: null, tool_calls: [call('run', { command: PROBE })] },
                { content: 'Implemented parseDuration.' },
              ]
            : [{ content: 'I cannot do this.' }];
        const message = script[Math.min(assistantTurns, script.length - 1)];
        return Response.json({ choices: [{ message: { role: 'assistant', reasoning_content: 'plan', ...message } }], usage });
      },
    });
  });
  afterAll(async () => {
    server?.stop(true);
    if (process.env.PTB_KEEP === undefined) await rm(dir, { recursive: true, force: true });
  });

  const cli = async (...args: string[]) => {
    const child = Bun.spawn(['bun', join(PACKAGE, 'src', 'cli.ts'), ...args], { stdout: 'pipe', stderr: 'pipe' });
    const [out, errText, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { out, err: errText, code };
  };

  test('two arms run, resume idempotently and compare', async () => {
    const results = join(dir, 'runs.jsonl');
    const keyFile = join(dir, 'key');
    await Bun.write(keyFile, 'sekrit\n');
    const base = ['--base-url', `http://127.0.0.1:${server.port}/v1`, '--only', 'duration-parse', '--reps', '1', '--results', results];
    const solver = await cli('run', '--arm', 'solver', '--model', 'solver', '--api-key-file', keyFile, '--temperature', '1', '--top-p', '1', ...base);
    expect(solver.code).toBe(0);
    expect(solver.out).toContain('duration-parse rep 0: PASS (finished)');
    const quitter = await cli('run', '--arm', 'quitter', '--model', 'quitter', '--no-api-key', '--temperature', '1', '--top-p', '1', ...base);
    expect(quitter.code).toBe(0);
    expect(quitter.out).toContain('FAIL (finished)');

    const again = await cli('run', '--arm', 'solver', '--model', 'solver', '--api-key-file', keyFile, '--temperature', '1', '--top-p', '1', ...base);
    expect(again.out).toContain('0 episodes pending');
    const changed = await cli('run', '--arm', 'solver', '--model', 'solver', '--no-api-key', ...base);
    expect(changed.code).toBe(64);
    expect(changed.err).toContain('use a new arm name for new settings');

    const report = await cli('report', '--a', 'solver', '--b', 'quitter', '--results', results);
    expect(report.code).toBe(0);
    expect(report.out).toContain('Only solver passed 1 pairs; only quitter passed 0.');
    expect(report.out).toContain('| solver | `solver` | 1/1 100%');

    expect(authHeaders).toContain('Bearer sekrit');
    expect(authHeaders).toContain(null);
    const first = requests[0] as { tools: unknown[]; temperature: number; top_p: number; max_tokens: number };
    expect(first.tools).toHaveLength(5);
    expect([first.temperature, first.top_p]).toEqual([1, 1]);
    expect(first.max_tokens).toBe(65_536);
    const second = requests[1] as { messages: Array<{ role: string; reasoning_content?: string }> };
    expect(second.messages.find((m) => m.role === 'assistant')?.reasoning_content).toBe('plan');

    const transcript = JSON.parse(await readFile(join(dir, 'transcripts', 'solver', 'duration-parse-0.json'), 'utf8')) as {
      transcript: Array<{ role: string; content: string }>;
    };
    expect(transcript.transcript.find((m) => m.role === 'tool' && m.content.includes('{"ok":true,"value":5400000}'))).toBeDefined();
  }, 120_000);

  test('an unreachable endpoint stops the arm without recording', async () => {
    const results = join(dir, 'down.jsonl');
    const down = await cli('run', '--arm', 'down', '--model', 'm', '--no-api-key', '--base-url', 'http://127.0.0.1:9/v1', '--only', 'duration-parse', '--reps', '1', '--results', results);
    expect(down.code).toBe(2);
    expect(down.err).toContain('endpoint-down');
    expect(await Bun.file(results).exists()).toBe(false);
  }, 60_000);

  test('SIGTERM mid-episode removes the sandbox and the lock and records nothing', async () => {
    const results = join(dir, 'killed.jsonl');
    const args = ['run', '--arm', 'sleeper', '--model', 'sleeper', '--no-api-key', '--base-url', `http://127.0.0.1:${server.port}/v1`];
    const child = Bun.spawn(['bun', join(PACKAGE, 'src', 'cli.ts'), ...args, '--only', 'duration-parse', '--reps', '1', '--results', results], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const ours = async () =>
      (await $`docker ps -a --filter name=ptb- --format {{.Names}}`.text()).split('\n').filter((n) => n.endsWith(`-${child.pid}`));
    for (let i = 0; i < 300 && !requests.some((r) => r.model === 'sleeper'); i += 1) await Bun.sleep(100);
    const [sandbox] = await ours();
    expect(sandbox).toBeDefined();
    const root = (await $`docker inspect -f ${'{{range .Mounts}}{{.Source}}{{end}}'} ${sandbox ?? ''}`.text()).trim();
    expect(await exists(root)).toBe(true);
    expect(await exists(`${results}.lock`)).toBe(true);

    child.kill('SIGTERM');
    const [errText, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(code).toBe(143);
    expect(errText).toContain('SIGTERM: cleaning up');
    expect(await ours()).toEqual([]);
    expect(await exists(root)).toBe(false);
    expect(await exists(`${results}.lock`)).toBe(false);
    expect(await exists(results)).toBe(false);
  }, 60_000);

  test('bad arguments are usage errors, not crashes', async () => {
    for (const extra of ['{bad', '[1]']) {
      const r = await cli('run', '--arm', 'x', '--model', 'm', '--no-api-key', '--extra-body', extra);
      expect(r.code).toBe(64);
      expect(r.err).toContain('--extra-body');
    }
    expect((await cli('run', '--arm', 'Not A Slug', '--model', 'm')).code).toBe(64);
    expect((await cli('run', '--arm', 'x', '--model', 'm', '--reps', '0')).code).toBe(64);
    expect((await cli('run', '--arm', 'x', '--model', 'm', '--bogus')).code).toBe(64);
    expect((await cli('report', '--a', 'x')).code).toBe(64);
    expect((await cli('nope')).code).toBe(64);
  });
});
