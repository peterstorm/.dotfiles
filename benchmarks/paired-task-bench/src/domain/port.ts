// The ports the episode needs from the shell. Each has a production adapter in infra/
// and a plain fake in the orchestrator tests.
import type { Result } from '../../../shared/result.ts';
import type { ChatMessage, CommandOutput, Reply } from './episode.ts';
import type { SandboxPath } from './sandbox-path.ts';

export type ChatError =
  | { kind: 'http'; status: number; body: string }
  | { kind: 'network'; message: string }
  | { kind: 'timeout' }
  | { kind: 'invalid-response'; issues: readonly string[] };

// One model turn: the conversation so far in, the reply (with its usage and latency) out.
// The adapter gives up after timeoutMs with a timeout error.
export type ChatModel = (
  messages: readonly ChatMessage[],
  limits: Readonly<{ maxTokens: number; timeoutMs: number }>,
) => Promise<Result<Reply, ChatError>>;

export type WorkspaceError = { kind: 'not-found'; path: SandboxPath } | { kind: 'not-a-file'; path: SandboxPath } | { kind: 'escapes'; path: SandboxPath };

// The episode's sandbox: a copy of the task's fixture the model may change freely.
export type Workspace = Readonly<{
  read: (path: SandboxPath) => Promise<Result<string, WorkspaceError>>;
  write: (path: SandboxPath, content: string) => Promise<Result<void, WorkspaceError>>;
  list: (path: SandboxPath) => Promise<Result<readonly string[], WorkspaceError>>;
  run: (command: string, timeoutSeconds: number) => Promise<CommandOutput>;
  // Copies the task's hidden tests into the sandbox and runs its check; exit 0 passes.
  check: () => Promise<CommandOutput>;
}>;

// Milliseconds on a monotonic clock.
export type Clock = () => number;
