// The episode loop against plain fakes: a scripted model, an in-memory workspace and a
// manual clock.
import { describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '../../../shared/result.ts';
import type { CommandOutput, Reply } from '../domain/episode.ts';
import type { Task, TaskId } from '../domain/model.ts';
import type { ChatError, ChatModel, Workspace, WorkspaceError } from '../domain/port.ts';
import { runEpisode } from './run-episode.ts';

const task: Task = {
  id: 'demo' as TaskId,
  digest: 'a'.repeat(64),
  title: 'Demo',
  maxSteps: 6,
  maxCompletionTokens: 10_000,
  timeoutSeconds: 60,
  check: ['bun', 'test'],
  prompt: 'Make answer.txt say 42.',
};

const fakeClock = () => {
  let t = 0;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

// An in-memory workspace whose check passes when answer.txt is "42".
const fakeWorkspace = (files: Record<string, string> = {}) => {
  const store = new Map(Object.entries(files));
  const commands: string[] = [];
  const workspace: Workspace = {
    read: async (path) => {
      const content = store.get(path);
      return content === undefined ? err<WorkspaceError>({ kind: 'not-found', path }) : ok(content);
    },
    write: async (path, content) => {
      store.set(path, content);
      return ok(undefined);
    },
    list: async () => ok([...store.keys()].sort()),
    run: async (command): Promise<CommandOutput> => {
      commands.push(command);
      return { exitCode: 0, output: `ran ${command}`, timedOut: false };
    },
    check: async () => ({ exitCode: store.get('answer.txt') === '42' ? 0 : 1, output: 'check output', timedOut: false }),
  };
  return { workspace, store, commands };
};

const turn = (calls: Array<[string, unknown]>, completionTokens = 100, content: string | null = null): Reply => ({
  content,
  reasoning: 'thinking',
  toolCalls: calls.map(([name, args], i) => ({ id: `call-${i}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })),
  usage: { promptTokens: 50, completionTokens, reasoningTokens: 20 },
  ms: 1_000,
});

// A scripted model: each call returns the next reply and advances the clock by its ms.
const scripted = (clock: ReturnType<typeof fakeClock>, replies: Array<Result<Reply, ChatError>>) => {
  const seen: Array<{ messages: number; maxTokens: number; timeoutMs: number }> = [];
  const chat: ChatModel = async (messages, limits) => {
    seen.push({ messages: messages.length, ...limits });
    const next = replies.shift() ?? ok(turn([], 1, 'done'));
    if (next.ok) clock.advance(next.value.ms);
    return next;
  };
  return { chat, seen };
};

describe('runEpisode', () => {
  test('a model that solves the task passes, with its cost tallied', async () => {
    const clock = fakeClock();
    const { workspace, store } = fakeWorkspace({ 'answer.txt': '41' });
    const { chat, seen } = scripted(clock, [
      ok(turn([['read_file', { path: 'answer.txt' }]])),
      ok(turn([['replace_in_file', { path: 'answer.txt', old: '41', new: '42' }], ['run', { command: 'cat answer.txt' }]])),
      ok(turn([], 30, 'Changed 41 to 42.')),
    ]);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.end).toEqual({ kind: 'finished' });
    expect(out.value.passed).toBe(true);
    expect(store.get('answer.txt')).toBe('42');
    expect(out.value.tally).toEqual({
      steps: 3,
      toolCalls: 3,
      brokenToolCalls: 0,
      promptTokens: 150,
      completionTokens: 230,
      reasoningTokens: 60,
      modelMs: 3_000,
      toolMs: 0,
    });
    expect(out.value.wallMs).toBe(3_000);
    // system + user, then assistant + 1 tool, then assistant + 2 tools
    expect(seen.map((s) => s.messages)).toEqual([2, 4, 7]);
    expect(out.value.transcript.at(-1)).toMatchObject({ role: 'assistant', content: 'Changed 41 to 42.' });
    expect(out.value.transcript[3]).toMatchObject({ role: 'tool', toolCallId: 'call-0', content: '41' });
  });

  test('broken tool calls are answered with an error, counted, and never reach the workspace', async () => {
    const clock = fakeClock();
    const { workspace, store, commands } = fakeWorkspace();
    const { chat } = scripted(clock, [
      ok(turn([['write_file', { path: '../escape.txt', content: 'x' }], ['nope', {}], ['run', '{not json']])),
      ok(turn([], 1, 'gave up')),
    ]);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    if (!out.ok) throw new Error('aborted');
    expect(out.value.tally.brokenToolCalls).toBe(3);
    expect(store.size).toBe(0);
    expect(commands).toEqual([]);
    expect(out.value.passed).toBe(false);
    const toolReplies = out.value.transcript.filter((m) => m.role === 'tool').map((m) => (m.role === 'tool' ? m.content : ''));
    expect(toolReplies[0]).toContain("path '../escape.txt' is not allowed (escapes)");
    expect(toolReplies[1]).toContain("there is no tool named 'nope'");
    expect(toolReplies[2]).toContain('not valid JSON');
  });

  test('the step budget ends the episode, and the check still runs', async () => {
    const clock = fakeClock();
    const { workspace } = fakeWorkspace({ 'answer.txt': '42' });
    const forever = Array.from({ length: 20 }, () => ok(turn([['list_files', {}]])));
    const { chat } = scripted(clock, forever);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    if (!out.ok) throw new Error('aborted');
    expect(out.value.end).toEqual({ kind: 'step-limit' });
    expect(out.value.tally.steps).toBe(task.maxSteps);
    expect(out.value.passed).toBe(true);
  });

  test('the token budget caps each request and ends the episode', async () => {
    const clock = fakeClock();
    const { workspace } = fakeWorkspace();
    const { chat, seen } = scripted(clock, [ok(turn([['list_files', {}]], 9_000)), ok(turn([['list_files', {}]], 1_000))]);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    if (!out.ok) throw new Error('aborted');
    expect(seen.map((s) => s.maxTokens)).toEqual([10_000, 1_000]);
    expect(out.value.end).toEqual({ kind: 'token-limit' });
  });

  test('the time budget bounds each request and ends the episode', async () => {
    const clock = fakeClock();
    const { workspace } = fakeWorkspace();
    const slow = { ...turn([['list_files', {}]]), ms: 45_000 };
    const { chat, seen } = scripted(clock, [ok(slow), ok(slow)]);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    if (!out.ok) throw new Error('aborted');
    expect(seen.map((s) => s.timeoutMs)).toEqual([60_000, 15_000]);
    expect(out.value.end).toEqual({ kind: 'time-limit' });
  });

  test('a request timeout is a time limit; an HTTP error is a model error', async () => {
    const clock = fakeClock();
    const timedOut = await runEpisode(task, { chat: scripted(clock, [err({ kind: 'timeout' })]).chat, workspace: fakeWorkspace().workspace, clock: clock.now });
    expect(timedOut.ok && timedOut.value.end).toEqual({ kind: 'time-limit' });
    const http = await runEpisode(task, {
      chat: scripted(clock, [err({ kind: 'http', status: 400, body: 'context length exceeded' })]).chat,
      workspace: fakeWorkspace().workspace,
      clock: clock.now,
    });
    expect(http.ok && http.value.end).toEqual({ kind: 'model-error', message: 'HTTP 400: context length exceeded' });
  });

  test('an unreachable endpoint aborts the episode instead of recording it', async () => {
    const clock = fakeClock();
    const out = await runEpisode(task, {
      chat: scripted(clock, [err({ kind: 'network', message: 'ECONNREFUSED' })]).chat,
      workspace: fakeWorkspace().workspace,
      clock: clock.now,
    });
    expect(out).toEqual({ ok: false, error: { kind: 'endpoint-down', message: 'ECONNREFUSED' } });
  });

  test('replace_in_file explains a missing or ambiguous match', async () => {
    const clock = fakeClock();
    const { workspace } = fakeWorkspace({ 'a.txt': 'x x' });
    const { chat } = scripted(clock, [
      ok(turn([['replace_in_file', { path: 'a.txt', old: 'x', new: 'y' }], ['replace_in_file', { path: 'a.txt', old: 'z', new: 'y' }], ['read_file', { path: 'b.txt' }]])),
    ]);
    const out = await runEpisode(task, { chat, workspace, clock: clock.now });
    if (!out.ok) throw new Error('aborted');
    const replies = out.value.transcript.flatMap((m) => (m.role === 'tool' ? [m.content] : []));
    expect(replies).toEqual([
      'error: `old` occurs 2 times in a.txt; include more context',
      'error: `old` does not occur in a.txt',
      'error: b.txt does not exist',
    ]);
    expect(out.value.tally.brokenToolCalls).toBe(0);
  });
});
