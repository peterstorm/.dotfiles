// One episode: the model turns and tool calls of one arm on one task, then the task's
// check. All I/O goes through the ports; every decision is a pure function in domain/.
import { assertNever, err, ok, type Result } from '../../../shared/result.ts';
import {
  addReply,
  addToolCall,
  assistantMessage,
  budgetVerdict,
  type ChatMessage,
  type RawToolCall,
  clip,
  describeCommandOutput,
  replaceOnce,
  SYSTEM_PROMPT,
  TOOL_OUTPUT_MAX_CHARS,
} from '../domain/episode.ts';
import { emptyTally, type EpisodeEnd, type Tally, type Task } from '../domain/model.ts';
import type { ChatError, ChatModel, Clock, Workspace, WorkspaceError } from '../domain/port.ts';
import { describeToolCallError, parseToolCall, type ToolRequest } from '../domain/tool-call.ts';

// A `run` command gets this long, or what is left of the episode if that is less.
export const COMMAND_TIMEOUT_S = 120;
// The check's output tail kept in the record.
export const CHECK_TAIL_CHARS = 2_000;

export type EpisodeOutcome = Readonly<{
  end: EpisodeEnd;
  transcript: readonly ChatMessage[];
  passed: boolean;
  checkExit: number;
  checkTail: string;
  tally: Tally;
  wallMs: number;
}>;

// The endpoint could not be reached: infrastructure, not model behaviour. The episode is
// not recorded, so a re-run attempts it again.
export type EpisodeAbort = Readonly<{ kind: 'endpoint-down'; message: string }>;

const describeWorkspaceError = (e: WorkspaceError): string => {
  switch (e.kind) {
    case 'not-found':
      return `error: ${e.path} does not exist`;
    case 'not-a-file':
      return `error: ${e.path} is not a regular file`;
    case 'escapes':
      return `error: ${e.path} resolves outside the project`;
    default:
      return assertNever(e);
  }
};

const describeChatError = (e: ChatError): string => {
  switch (e.kind) {
    case 'http':
      return `HTTP ${e.status}: ${clip(e.body, 400)}`;
    case 'network':
      return `network: ${e.message}`;
    case 'timeout':
      return 'timeout';
    case 'invalid-response':
      return `invalid response: ${e.issues.join('; ')}`;
    default:
      return assertNever(e);
  }
};

// perform: one parsed tool request against the workspace, as the text the model reads.
const perform = async (workspace: Workspace, request: ToolRequest, commandTimeoutS: number): Promise<string> => {
  switch (request.tool) {
    case 'read_file': {
      const read = await workspace.read(request.path);
      return read.ok ? clip(read.value, TOOL_OUTPUT_MAX_CHARS) : describeWorkspaceError(read.error);
    }
    case 'write_file': {
      const written = await workspace.write(request.path, request.content);
      return written.ok ? `wrote ${request.content.length} characters to ${request.path}` : describeWorkspaceError(written.error);
    }
    case 'replace_in_file': {
      const read = await workspace.read(request.path);
      if (!read.ok) return describeWorkspaceError(read.error);
      const replaced = replaceOnce(read.value, request.old, request.new);
      if (!replaced.ok) {
        return replaced.error.kind === 'not-found'
          ? `error: \`old\` does not occur in ${request.path}`
          : `error: \`old\` occurs ${replaced.error.count} times in ${request.path}; include more context`;
      }
      const written = await workspace.write(request.path, replaced.value);
      return written.ok ? `replaced 1 occurrence in ${request.path}` : describeWorkspaceError(written.error);
    }
    case 'list_files': {
      const listed = await workspace.list(request.path);
      return listed.ok ? clip(listed.value.join('\n') || '(empty)', TOOL_OUTPUT_MAX_CHARS) : describeWorkspaceError(listed.error);
    }
    case 'run':
      return describeCommandOutput(await workspace.run(request.command, commandTimeoutS));
    default:
      return assertNever(request);
  }
};

type Ports = Readonly<{ chat: ChatModel; workspace: Workspace; clock: Clock }>;

// The conversation so far and what it cost.
type Conversation = Readonly<{ messages: readonly ChatMessage[]; tally: Tally }>;

// answerToolCalls: CALLS performed in order, each answered with a tool message; a call
// that does not parse is answered with its error and counted as broken.
const answerToolCalls = async (
  calls: readonly RawToolCall[],
  conversation: Conversation,
  ports: Ports,
  remainingMs: () => number,
): Promise<Conversation> => {
  let { messages, tally } = conversation;
  for (const call of calls) {
    const began = ports.clock();
    const request = parseToolCall(call.name, call.arguments);
    const remainingS = Math.max(1, Math.floor(remainingMs() / 1000));
    const content = request.ok
      ? await perform(ports.workspace, request.value, Math.min(COMMAND_TIMEOUT_S, remainingS))
      : describeToolCallError(request.error);
    tally = addToolCall(tally, ports.clock() - began, !request.ok);
    messages = [...messages, { role: 'tool', toolCallId: call.id, content }];
  }
  return { messages, tally };
};

// converse: model turns until the model stops calling tools or a budget runs out.
const converse = async (task: Task, ports: Ports, elapsed: () => number): Promise<Result<Conversation & { end: EpisodeEnd }, EpisodeAbort>> => {
  const budget = { maxSteps: task.maxSteps, maxCompletionTokens: task.maxCompletionTokens, timeoutMs: task.timeoutSeconds * 1000 };
  const remainingMs = () => budget.timeoutMs - elapsed();
  let conversation: Conversation = {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: task.prompt },
    ],
    tally: emptyTally,
  };
  for (;;) {
    const verdict = budgetVerdict(conversation.tally, budget, elapsed());
    if (verdict.kind === 'exhausted') return ok({ ...conversation, end: verdict.end });
    const reply = await ports.chat(conversation.messages, { maxTokens: verdict.maxTokens, timeoutMs: remainingMs() });
    if (!reply.ok) {
      if (reply.error.kind === 'network') return err({ kind: 'endpoint-down', message: reply.error.message });
      const end: EpisodeEnd =
        reply.error.kind === 'timeout' ? { kind: 'time-limit' } : { kind: 'model-error', message: describeChatError(reply.error) };
      return ok({ ...conversation, end });
    }
    conversation = { messages: [...conversation.messages, assistantMessage(reply.value)], tally: addReply(conversation.tally, reply.value) };
    if (reply.value.toolCalls.length === 0) return ok({ ...conversation, end: { kind: 'finished' } });
    conversation = await answerToolCalls(reply.value.toolCalls, conversation, ports, remainingMs);
  }
};

export const runEpisode = async (task: Task, ports: Ports): Promise<Result<EpisodeOutcome, EpisodeAbort>> => {
  const start = ports.clock();
  const elapsed = () => ports.clock() - start;
  const conversation = await converse(task, ports, elapsed);
  if (!conversation.ok) return conversation;
  const wallMs = elapsed();
  const check = await ports.workspace.check();
  return ok({
    end: conversation.value.end,
    transcript: conversation.value.messages,
    passed: check.exitCode === 0 && !check.timedOut,
    checkExit: check.exitCode,
    checkTail: check.output.slice(-CHECK_TAIL_CHARS),
    tally: conversation.value.tally,
    wallMs,
  });
};
