// The five tools the model gets, as OpenAI function definitions, and the parse of one
// call into a ToolRequest. A call that does not parse is answered with its error and
// counted as broken; it never reaches the sandbox.
import { z } from 'zod';
import { assertNever, err, ok, type Result } from '../../../shared/result.ts';
import { parseSandboxPath, type PathError, type SandboxPath } from './sandbox-path.ts';

export type ToolRequest =
  | { readonly tool: 'read_file'; readonly path: SandboxPath }
  | { readonly tool: 'write_file'; readonly path: SandboxPath; readonly content: string }
  | { readonly tool: 'replace_in_file'; readonly path: SandboxPath; readonly old: string; readonly new: string }
  | { readonly tool: 'list_files'; readonly path: SandboxPath }
  | { readonly tool: 'run'; readonly command: string };

export type ToolCallError =
  | { kind: 'unknown-tool'; name: string }
  | { kind: 'bad-json'; name: string }
  | { kind: 'bad-arguments'; name: string; issues: readonly string[] }
  | PathError;

const path = z.string();
const argumentSchemas = {
  read_file: z.object({ path }).strict(),
  write_file: z.object({ path, content: z.string() }).strict(),
  replace_in_file: z.object({ path, old: z.string().min(1), new: z.string() }).strict(),
  list_files: z.object({ path: path.optional() }).strict(),
  run: z.object({ command: z.string().min(1) }).strict(),
} as const;

type ToolName = keyof typeof argumentSchemas;
const isToolName = (name: string): name is ToolName => Object.hasOwn(argumentSchemas, name);

export const parseToolCall = (name: string, argumentsJson: string): Result<ToolRequest, ToolCallError> => {
  if (!isToolName(name)) return err({ kind: 'unknown-tool', name });
  let raw: unknown;
  try {
    raw = JSON.parse(argumentsJson === '' ? '{}' : argumentsJson);
  } catch {
    return err({ kind: 'bad-json', name });
  }
  const withPath = (rawPath: string, build: (p: SandboxPath) => ToolRequest): Result<ToolRequest, ToolCallError> => {
    const parsed = parseSandboxPath(rawPath);
    return parsed.ok ? ok(build(parsed.value)) : parsed;
  };
  const bad = (issues: readonly z.core.$ZodIssue[]) => err({ kind: 'bad-arguments' as const, name, issues: issues.map((i) => i.message) });
  switch (name) {
    case 'read_file': {
      const a = argumentSchemas.read_file.safeParse(raw);
      return a.success ? withPath(a.data.path, (p) => ({ tool: 'read_file', path: p })) : bad(a.error.issues);
    }
    case 'write_file': {
      const a = argumentSchemas.write_file.safeParse(raw);
      return a.success ? withPath(a.data.path, (p) => ({ tool: 'write_file', path: p, content: a.data.content })) : bad(a.error.issues);
    }
    case 'replace_in_file': {
      const a = argumentSchemas.replace_in_file.safeParse(raw);
      return a.success
        ? withPath(a.data.path, (p) => ({ tool: 'replace_in_file', path: p, old: a.data.old, new: a.data.new }))
        : bad(a.error.issues);
    }
    case 'list_files': {
      const a = argumentSchemas.list_files.safeParse(raw);
      return a.success ? withPath(a.data.path ?? '.', (p) => ({ tool: 'list_files', path: p })) : bad(a.error.issues);
    }
    case 'run': {
      const a = argumentSchemas.run.safeParse(raw);
      return a.success ? ok({ tool: 'run', command: a.data.command }) : bad(a.error.issues);
    }
    default: {
      return assertNever(name);
    }
  }
};

export const describeToolCallError = (e: ToolCallError): string => {
  switch (e.kind) {
    case 'unknown-tool':
      return `error: there is no tool named '${e.name}'`;
    case 'bad-json':
      return `error: the arguments to ${e.name} are not valid JSON`;
    case 'bad-arguments':
      return `error: bad arguments to ${e.name}: ${e.issues.join('; ')}`;
    case 'bad-path':
      return `error: path '${e.path}' is not allowed (${e.reason}); use a path relative to the project root`;
    default: {
      return assertNever(e);
    }
  }
};

// The definitions sent with every request.
export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file. The path is relative to the project root.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a text file with the given content. Parent directories are created.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace_in_file',
      description: 'Replace exactly one occurrence of `old` with `new` in a file. Fails if `old` occurs zero or several times.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } },
        required: ['path', 'old', 'new'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files under a directory (default: the project root), recursively.',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run',
      description:
        'Run a bash command in the project root (Bun 1.4 is installed; no network). Returns the exit code and the combined output.',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
  },
] as const;
