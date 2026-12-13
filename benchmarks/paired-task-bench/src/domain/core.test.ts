// Business rules of the core: path parsing, tool-call parsing, episode arithmetic.
import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { addReply, budgetVerdict, clip, MAX_TOKENS_PER_REQUEST, type Reply, replaceOnce } from './episode.ts';
import { emptyTally, parseRunRecords, parseTask } from './model.ts';
import { HIDDEN_DIR, parseSandboxPath } from './sandbox-path.ts';
import { parseToolCall } from './tool-call.ts';

describe('parseSandboxPath', () => {
  test.each(['src/a.ts', './src/a.ts', 'src//a.ts', 'a/../b', '.', 'src/'])('accepts %p', (p) => {
    expect(parseSandboxPath(p).ok).toBe(true);
  });
  test.each([
    ['', 'empty'],
    ['  ', 'empty'],
    ['/etc/passwd', 'absolute'],
    ['..', 'escapes'],
    ['../x', 'escapes'],
    ['a/../../x', 'escapes'],
    [HIDDEN_DIR, 'hidden-tests'],
    [`${HIDDEN_DIR}/t.test.ts`, 'hidden-tests'],
    [`a/../${HIDDEN_DIR}/t.ts`, 'hidden-tests'],
    ['a\0b', 'nul'],
  ])('refuses %p (%s)', (p, reason) => {
    const parsed = parseSandboxPath(p);
    expect<string | null>(parsed.ok ? null : parsed.error.reason).toBe(reason);
  });
  test('a parsed path never leaves the root or reaches the hidden tests', () => {
    const segment = fc.constantFrom('a', 'b', '..', '.', '', HIDDEN_DIR, 'src');
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 8 }), fc.boolean(), (parts, absolute) => {
        const parsed = parseSandboxPath(`${absolute ? '/' : ''}${parts.join('/')}`);
        if (!parsed.ok) return;
        const p = parsed.value;
        expect(p.startsWith('/')).toBe(false);
        expect(p === '..' || p.startsWith('../')).toBe(false);
        expect(p.split('/')[0]).not.toBe(HIDDEN_DIR);
        expect(p.split('/')).not.toContain('..');
      }),
    );
  });
});

describe('parseToolCall', () => {
  test('parses each tool', () => {
    expect(parseToolCall('read_file', '{"path":"src/a.ts"}')).toEqual({ ok: true, value: { tool: 'read_file', path: 'src/a.ts' } as never });
    expect(parseToolCall('list_files', '')).toEqual({ ok: true, value: { tool: 'list_files', path: '.' } as never });
    expect(parseToolCall('run', '{"command":"bun test"}')).toEqual({ ok: true, value: { tool: 'run', command: 'bun test' } });
    const replaced = parseToolCall('replace_in_file', '{"path":"a","old":"x","new":""}');
    expect(replaced.ok && replaced.value.tool).toBe('replace_in_file');
  });
  test.each([
    ['nope', '{}', 'unknown-tool'],
    ['read_file', '{path:', 'bad-json'],
    ['read_file', '{"file":"a"}', 'bad-arguments'],
    ['write_file', '{"path":"a"}', 'bad-arguments'],
    ['replace_in_file', '{"path":"a","old":"","new":"x"}', 'bad-arguments'],
    ['run', '{"command":""}', 'bad-arguments'],
    ['read_file', '{"path":"../x"}', 'bad-path'],
    ['write_file', `{"path":"${HIDDEN_DIR}/x","content":""}`, 'bad-path'],
  ])('%s %s is %s', (name, args, kind) => {
    const parsed = parseToolCall(name, args);
    expect<string | null>(parsed.ok ? null : parsed.error.kind).toBe(kind);
  });
  test('never throws on arbitrary input', () => {
    fc.assert(fc.property(fc.string(), fc.string(), (name, args) => void parseToolCall(name, args)));
    fc.assert(fc.property(fc.json(), (json) => void parseToolCall('write_file', json)));
  });
});

const reply = (completionTokens: number, toolCalls = 0, reasoningTokens: number | null = null): Reply => ({
  content: null,
  reasoning: null,
  toolCalls: Array.from({ length: toolCalls }, (_, i) => ({ id: `c${i}`, name: 'run', arguments: '{}' })),
  usage: { promptTokens: 10, completionTokens, reasoningTokens },
  ms: 5,
});

describe('episode arithmetic', () => {
  const budget = { maxSteps: 3, maxCompletionTokens: 100_000, timeoutMs: 1_000 };
  test('budgets end the episode in order: time, steps, tokens', () => {
    expect(budgetVerdict(emptyTally, budget, 1_000)).toEqual({ kind: 'exhausted', end: { kind: 'time-limit' } });
    const three = [1, 2, 3].reduce((t) => addReply(t, reply(1)), emptyTally);
    expect(budgetVerdict(three, budget, 0)).toEqual({ kind: 'exhausted', end: { kind: 'step-limit' } });
    expect(budgetVerdict(addReply(emptyTally, reply(100_000)), budget, 0)).toEqual({ kind: 'exhausted', end: { kind: 'token-limit' } });
  });
  test('a turn may ask for the remaining tokens, at most the per-request cap', () => {
    expect(budgetVerdict(addReply(emptyTally, reply(99_000)), budget, 0)).toEqual({ kind: 'within', maxTokens: 1_000 });
    expect(budgetVerdict(emptyTally, budget, 0)).toEqual({ kind: 'within', maxTokens: MAX_TOKENS_PER_REQUEST });
  });
  test('reasoning tokens stay null until a server reports them', () => {
    const t = addReply(addReply(emptyTally, reply(5)), reply(5, 0, 3));
    expect(t.reasoningTokens).toBe(3);
    expect(addReply(emptyTally, reply(5)).reasoningTokens).toBeNull();
  });
  test('addReply sums usage and counts calls', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat(10_000), fc.nat(4)), { maxLength: 20 }), (turns) => {
        const t = turns.reduce((acc, [tokens, calls]) => addReply(acc, reply(tokens, calls)), emptyTally);
        expect(t.steps).toBe(turns.length);
        expect(t.completionTokens).toBe(turns.reduce((s, [tokens]) => s + tokens, 0));
        expect(t.toolCalls).toBe(turns.reduce((s, [, calls]) => s + calls, 0));
      }),
    );
  });
  test('clip keeps short text and bounds long text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 3_000 }), fc.integer({ min: 100, max: 2_000 }), (text, max) => {
        const out = clip(text, max);
        if (text.length <= max) expect(out).toBe(text);
        else {
          expect(out.length).toBeLessThanOrEqual(max + 64);
          expect(out).toContain('characters cut');
          expect(text.startsWith(out.slice(0, 10))).toBe(true);
        }
      }),
    );
  });
  test('replaceOnce replaces exactly one occurrence or says why not', () => {
    expect(replaceOnce('a b a', 'b', 'c')).toEqual({ ok: true, value: 'a c a' });
    expect(replaceOnce('a b a', 'a', 'c')).toEqual({ ok: false, error: { kind: 'ambiguous', count: 2 } });
    expect(replaceOnce('aaa', 'aa', 'b')).toEqual({ ok: false, error: { kind: 'ambiguous', count: 2 } });
    expect(replaceOnce('abc', 'x', 'y')).toEqual({ ok: false, error: { kind: 'not-found' } });
    fc.assert(
      fc.property(fc.string(), fc.string({ minLength: 1 }), fc.string(), fc.string(), (pre, old, post, rep) => {
        const text = `${pre}${old}${post}`;
        const out = replaceOnce(text, old, rep);
        const once = text.indexOf(old) === text.lastIndexOf(old);
        expect(out.ok).toBe(once);
        if (out.ok) expect(out.value).toBe(text.replace(old, () => rep));
      }),
    );
  });
});

describe('wire parsing', () => {
  const digest = 'a'.repeat(64);
  const taskJson = { id: 'demo', title: 'Demo', maxSteps: 5, maxCompletionTokens: 2_000, timeoutSeconds: 60, check: ['bun', 'test'] };
  test('parseTask', () => {
    expect(parseTask(taskJson, 'do it', digest, 'demo').ok).toBe(true);
    expect(parseTask(taskJson, 'do it', digest, 'other').ok).toBe(false);
    expect(parseTask(taskJson, '  ', digest, 'demo').ok).toBe(false);
    expect(parseTask({ ...taskJson, extra: 1 }, 'x', digest, 'demo').ok).toBe(false);
    expect(parseTask({ ...taskJson, check: [] }, 'x', digest, 'demo').ok).toBe(false);
    expect(parseTask(taskJson, 'x', 'nope', 'demo').ok).toBe(false);
  });
  test('parseRunRecords reports the first bad line', () => {
    expect(parseRunRecords('\n\n')).toEqual({ ok: true, value: [] });
    const bad = parseRunRecords('\n{"schema":"x"}\n');
    expect(bad.ok ? 0 : bad.error.line).toBe(2);
    const notJson = parseRunRecords('{');
    expect(notJson.ok ? null : notJson.error.issues).toEqual(['not JSON']);
  });
});
