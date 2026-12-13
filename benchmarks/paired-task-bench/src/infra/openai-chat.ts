// The ChatModel port over an OpenAI-compatible /chat/completions endpoint (Maya's
// server.py for ds4-native, Flare, vLLM). Non-streaming: one request per model turn,
// timed from send to the parsed body. The response is wire data and is parsed.
import { z } from 'zod';
import { assertNever, err, ok, type Result } from '../../../shared/result.ts';
import type { ChatMessage, Reply } from '../domain/episode.ts';
import type { ArmSettings } from '../domain/model.ts';
import type { ChatError, ChatModel } from '../domain/port.ts';
import { TOOL_DEFINITIONS } from '../domain/tool-call.ts';

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          // DeepSeek and vLLM name it reasoning_content; some servers say reasoning.
          reasoning_content: z.string().nullish(),
          reasoning: z.string().nullish(),
          tool_calls: z
            .array(z.object({ id: z.string(), function: z.object({ name: z.string(), arguments: z.string().nullish() }) }))
            .nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    completion_tokens_details: z.object({ reasoning_tokens: z.number().int().nonnegative().nullish() }).nullish(),
  }),
});

// toWire: one domain message as the OpenAI wire shape. Reasoning goes back as
// reasoning_content: DeepSeek's thinking-with-tools mode expects it on tool turns.
export const toWire = (m: ChatMessage): Record<string, unknown> => {
  switch (m.role) {
    case 'system':
    case 'user':
      return { role: m.role, content: m.content };
    case 'assistant':
      return {
        role: 'assistant',
        content: m.content,
        ...(m.reasoning === null ? {} : { reasoning_content: m.reasoning }),
        ...(m.toolCalls.length === 0
          ? {}
          : { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) }),
      };
    case 'tool':
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    default:
      return assertNever(m);
  }
};

// parseReply: a /chat/completions body as a Reply, or the issues that stop it.
export const parseReply = (raw: unknown, ms: number): Result<Reply, ChatError> => {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) {
    return err({ kind: 'invalid-response', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  }
  const { choices, usage } = parsed.data;
  const message = choices[0]?.message;
  if (message === undefined) return err({ kind: 'invalid-response', issues: ['no choice'] });
  return ok({
    content: message.content ?? null,
    reasoning: message.reasoning_content ?? message.reasoning ?? null,
    toolCalls: (message.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments ?? '' })),
    usage: {
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? null,
    },
    ms,
  });
};

// transportError: why a request failed. It is a timeout only when the episode's own
// deadline fired. Anything else the transport throws, a reset or a runtime's own timer,
// is a network failure: it stops the arm rather than failing the model.
export const transportError = (e: unknown, deadlinePassed: boolean): ChatError =>
  deadlinePassed ? { kind: 'timeout' } : { kind: 'network', message: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };

// Bun's fetch has an idle timer of its own: a request that receives nothing for 300 s
// fails with a TimeoutError, checked on a coarse tick, so somewhere in 300–360 s
// (measured with Bun 1.4.4, 2026-12-13). A non-streaming request receives nothing until
// the model finishes, and native at ~100 tok/s passes 300 s after ~30k tokens in one
// turn; the 2026-12-13 hard pilot lost a job-queue turn that way. `timeout: false`
// turns that timer off, so the episode's deadline is the only one.
type BunRequestInit = RequestInit & Readonly<{ timeout: false }>;

export type Endpoint = Readonly<{ baseUrl: string; apiKey: string | null }>;

export const openAiChat = (endpoint: Endpoint, settings: ArmSettings): ChatModel => {
  // The CLI parsed it into canonical JSON of an object; a throw here is a programming error.
  const extraFields = z.record(z.string(), z.unknown()).parse(JSON.parse(settings.extraBody));
  return async (messages, limits) => {
    const body = {
      ...extraFields,
      model: settings.model,
      messages: messages.map(toWire),
      tools: TOOL_DEFINITIONS,
      tool_choice: 'auto',
      max_tokens: limits.maxTokens,
      stream: false,
      ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
      ...(settings.topP === null ? {} : { top_p: settings.topP }),
    };
    const deadline = AbortSignal.timeout(Math.max(1, limits.timeoutMs));
    const init: BunRequestInit = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(endpoint.apiKey === null ? {} : { authorization: `Bearer ${endpoint.apiKey}` }),
      },
      body: JSON.stringify(body),
      signal: deadline,
      timeout: false,
    };
    const began = performance.now();
    let response: Response;
    try {
      response = await fetch(`${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`, init);
    } catch (e) {
      return err(transportError(e, deadline.aborted));
    }
    let text: string;
    try {
      text = await response.text();
    } catch (e) {
      return err(transportError(e, deadline.aborted));
    }
    const ms = performance.now() - began;
    if (!response.ok) return err({ kind: 'http', status: response.status, body: text });
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return err({ kind: 'invalid-response', issues: ['body is not JSON'] });
    }
    return parseReply(raw, ms);
  };
};
