// One episode is one Arm attempting one Task: model turns, each possibly asking for
// tools, until the model answers without a tool call or a budget runs out. This module
// is the episode's arithmetic and decisions; orchestrator/run-episode.ts does the I/O.
import { err, ok, type Result } from '../../../shared/result.ts';
import type { EpisodeEnd, Tally } from './model.ts';

export type Usage = Readonly<{ promptTokens: number; completionTokens: number; reasoningTokens: number | null }>;
export type RawToolCall = Readonly<{ id: string; name: string; arguments: string }>;

// One model turn as the chat port returns it.
export type Reply = Readonly<{
  content: string | null;
  reasoning: string | null;
  toolCalls: readonly RawToolCall[];
  usage: Usage;
  ms: number;
}>;

export type ChatMessage =
  | Readonly<{ role: 'system'; content: string }>
  | Readonly<{ role: 'user'; content: string }>
  | Readonly<{ role: 'assistant'; content: string | null; reasoning: string | null; toolCalls: readonly RawToolCall[] }>
  | Readonly<{ role: 'tool'; toolCallId: string; content: string }>;

export type Budget = Readonly<{ maxSteps: number; maxCompletionTokens: number; timeoutMs: number }>;

export const addReply = (t: Tally, r: Reply): Tally => ({
  ...t,
  steps: t.steps + 1,
  toolCalls: t.toolCalls + r.toolCalls.length,
  promptTokens: t.promptTokens + r.usage.promptTokens,
  completionTokens: t.completionTokens + r.usage.completionTokens,
  reasoningTokens: r.usage.reasoningTokens === null ? t.reasoningTokens : (t.reasoningTokens ?? 0) + r.usage.reasoningTokens,
  modelMs: t.modelMs + r.ms,
});

export const addToolCall = (t: Tally, ms: number, broken: boolean): Tally => ({
  ...t,
  brokenToolCalls: t.brokenToolCalls + (broken ? 1 : 0),
  toolMs: t.toolMs + ms,
});

export type BudgetVerdict = { kind: 'within'; maxTokens: number } | { kind: 'exhausted'; end: EpisodeEnd };

// The largest reply one request may ask for; the episode's remaining token budget
// lowers it further.
export const MAX_TOKENS_PER_REQUEST = 65_536;

// budgetVerdict: whether another model turn fits, and how many tokens it may
// generate. Checked before every turn, so the first exhausted budget ends the episode.
export const budgetVerdict = (t: Tally, b: Budget, elapsedMs: number): BudgetVerdict => {
  if (elapsedMs >= b.timeoutMs) return { kind: 'exhausted', end: { kind: 'time-limit' } };
  if (t.steps >= b.maxSteps) return { kind: 'exhausted', end: { kind: 'step-limit' } };
  const remaining = b.maxCompletionTokens - t.completionTokens;
  if (remaining <= 0) return { kind: 'exhausted', end: { kind: 'token-limit' } };
  return { kind: 'within', maxTokens: Math.min(remaining, MAX_TOKENS_PER_REQUEST) };
};

export const assistantMessage = (r: Reply): ChatMessage => ({
  role: 'assistant',
  content: r.content,
  reasoning: r.reasoning,
  toolCalls: r.toolCalls,
});

// clip: TEXT, or its head and tail around a marker naming what was cut, so one huge
// tool output cannot flood the context the two arms are compared on.
export const clip = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - 64);
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${text.slice(0, head)}\n[… ${text.length - keep} characters cut …]\n${tail > 0 ? text.slice(-tail) : ''}`;
};

export const TOOL_OUTPUT_MAX_CHARS = 16_000;

export type ReplaceError = { kind: 'not-found' } | { kind: 'ambiguous'; count: number };

// replaceOnce: TEXT with its single occurrence of OLD replaced, or why not.
export const replaceOnce = (text: string, old: string, replacement: string): Result<string, ReplaceError> => {
  const first = text.indexOf(old);
  if (first < 0) return err({ kind: 'not-found' });
  let count = 1;
  for (let at = text.indexOf(old, first + 1); at >= 0; at = text.indexOf(old, at + 1)) count += 1;
  if (count > 1) return err({ kind: 'ambiguous', count });
  return ok(text.slice(0, first) + replacement + text.slice(first + old.length));
};

export type CommandOutput = Readonly<{ exitCode: number; output: string; timedOut: boolean }>;

export const describeCommandOutput = (o: CommandOutput): string =>
  `${o.timedOut ? 'timed out; ' : ''}exit code ${o.exitCode}\n${clip(o.output, TOOL_OUTPUT_MAX_CHARS)}`;

export const SYSTEM_PROMPT = [
  'You are a software engineer working in a small project. Use the tools to inspect and change it.',
  'Paths are relative to the project root. `run` executes bash in the project root; Bun 1.4 is installed and there is no network.',
  'When the task is complete, reply with a short summary and no tool call. Do not ask questions: nobody will answer.',
].join('\n');
