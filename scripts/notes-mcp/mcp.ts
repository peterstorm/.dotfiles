// ─── MCP JSON-RPC 2.0 protocol dispatcher for the Obsidian vault ──────────────
//
// Pure JSON-RPC 2.0 handler implementing MCP Streamable HTTP methods:
// initialize, ping, tools/list, tools/call, resources/list,
// resources/templates/list, and resources/read.

import { err, ok, type Result, type Vault, type VaultError } from './vault.ts';

export const SERVER_NAME = 'notes-mcp';
export const SERVER_VERSION = '1.0.0';
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

const SERVER_INSTRUCTIONS = [
  "This MCP server provides direct read and write access to Peter's Obsidian vault (remotevault).",
  'Start with vault_overview or search_notes to discover structure, MOCs, and existing notes.',
  'Notes use YAML frontmatter (title, date, tags, up: "[[<folder>/MOC]]") and wikilinks ([[path/to/note]]).',
  'For quick unfiled captures that do not fit an existing topic folder, create notes under inbox/.',
  'Prefer update_note with find/replace or append over full overwrites when editing existing notes.',
].join(' ');

export type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | Readonly<{ jsonrpc: '2.0'; id: JsonRpcId; result: unknown }>
  | Readonly<{ jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string; data?: unknown } }>;

export type ToolDefinition = Readonly<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Readonly<{
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: false;
  }>;
}>;

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'vault_overview',
    description:
      'Get an overview of the Obsidian vault: _index.md contents, top-level folders with note counts, and the most recently modified notes.',
    inputSchema: {
      type: 'object',
      properties: {
        recent_limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 15,
          description: 'Number of recently modified notes to include (default 15, max 50).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_notes',
    description: 'List markdown notes and subfolders inside the vault or a specific folder.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: {
          type: 'string',
          description: 'Vault-relative folder path (omit or empty string for vault root).',
        },
        recursive: {
          type: 'boolean',
          default: true,
          description: 'Whether to include notes in nested subfolders (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          default: 200,
          description: 'Maximum number of notes to return (default 200, max 1000).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'search_notes',
    description:
      'Search notes by text/regex query and/or frontmatter/inline tag, optionally scoped to a folder. Returns matching paths, titles, tags, and line snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Case-insensitive text or regex pattern to match against path, title, and content.',
        },
        folder: {
          type: 'string',
          description: 'Optional vault-relative folder prefix to restrict search.',
        },
        tag: {
          type: 'string',
          description: 'Optional tag filter (with or without leading #).',
        },
        regex: {
          type: 'boolean',
          default: false,
          description: 'Treat query as a regular expression instead of a literal substring (default false).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 20,
          description: 'Maximum matching notes to return (default 20, max 100).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'read_note',
    description: 'Read a markdown note from the vault, optionally restricted to a 1-indexed line range.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Vault-relative path to the markdown note (e.g. "homelab/MOC.md").',
        },
        start_line: {
          type: 'integer',
          minimum: 1,
          description: 'Optional 1-indexed first line to read.',
        },
        end_line: {
          type: 'integer',
          minimum: 1,
          description: 'Optional 1-indexed last line to read (inclusive).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'read_notes_batch',
    description: 'Read up to 10 markdown notes in a single call to minimize round-trips.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 10,
          description: 'Vault-relative paths to markdown notes (max 10).',
        },
      },
      required: ['paths'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'create_note',
    description:
      'Create a new markdown note anywhere in the vault (parent folders are created automatically). Fails if the note exists unless overwrite=true.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Vault-relative path ending in .md (e.g. "inbox/2027-01-02-idea.md").',
        },
        content: {
          type: 'string',
          description: 'Full markdown content of the note, including YAML frontmatter when appropriate.',
        },
        overwrite: {
          type: 'boolean',
          default: false,
          description: 'Replace an existing note if true (default false).',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_note',
    description:
      'Modify an existing markdown note using exactly one mode: targeted find+replace, append text to the end, or full content replacement.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Vault-relative path to the existing .md note.',
        },
        content: {
          type: 'string',
          description: 'Full replacement content (mutually exclusive with find/replace and append).',
        },
        find: {
          type: 'string',
          description: 'Exact substring to replace (must be paired with replace).',
        },
        replace: {
          type: 'string',
          description: 'Replacement string for find.',
        },
        replace_all: {
          type: 'boolean',
          default: false,
          description: 'Replace every occurrence of find instead of requiring a unique match (default false).',
        },
        append: {
          type: 'string',
          description: 'Text to append to the end of the note (mutually exclusive with content and find/replace).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'move_note',
    description: 'Move or rename a markdown note within the vault.',
    inputSchema: {
      type: 'object',
      properties: {
        from_path: {
          type: 'string',
          description: 'Current vault-relative path ending in .md.',
        },
        to_path: {
          type: 'string',
          description: 'New vault-relative path ending in .md.',
        },
        overwrite: {
          type: 'boolean',
          default: false,
          description: 'Overwrite destination if it already exists (default false).',
        },
      },
      required: ['from_path', 'to_path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'delete_note',
    description: 'Permanently delete a markdown note from the vault.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Vault-relative path to the .md note to delete.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];

const WRITE_TOOLS = new Set(['create_note', 'update_note', 'move_note', 'delete_note']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item): item is string => typeof item === 'string');

const reqString = (v: unknown, name: string): Result<string, string> =>
  typeof v === 'string' ? ok(v) : err(`${name} must be a string`);

const optString = (v: unknown, name: string): Result<string | undefined, string> =>
  v === undefined ? ok(undefined) : reqString(v, name);

const optBool = (v: unknown, name: string): Result<boolean | undefined, string> =>
  v === undefined ? ok(undefined) : typeof v === 'boolean' ? ok(v) : err(`${name} must be a boolean`);

const optInt = (v: unknown, name: string): Result<number | undefined, string> =>
  v === undefined
    ? ok(undefined)
    : typeof v === 'number' && Number.isFinite(v)
      ? ok(Math.floor(v))
      : err(`${name} must be a number`);

type ToolCallResult =
  | Readonly<{ content: readonly Readonly<{ type: 'text'; text: string }>[] }>
  | Readonly<{ content: readonly Readonly<{ type: 'text'; text: string }>[]; isError: true }>;

const okTool = (payload: unknown): ToolCallResult => ({
  content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
});

const errTool = (message: string): ToolCallResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

const fromVault = <T>(res: Result<T, VaultError>): ToolCallResult =>
  res.ok ? okTool(res.value) : errTool(`${res.error.code}: ${res.error.message}`);

export type DispatchContext = Readonly<{
  vault: Vault;
  scopes: readonly string[];
}>;

export type DispatchOutcome =
  | Readonly<{ kind: 'notification' }>
  | Readonly<{ kind: 'response'; body: JsonRpcResponse; initialized?: boolean }>;

const assertNever = (value: never): never => {
  throw new Error(`unreachable: ${JSON.stringify(value)}`);
};

type ToolName =
  | 'vault_overview'
  | 'list_notes'
  | 'search_notes'
  | 'read_note'
  | 'read_notes_batch'
  | 'create_note'
  | 'update_note'
  | 'move_note'
  | 'delete_note';

const TOOL_NAME_SET = new Set<string>([
  'vault_overview',
  'list_notes',
  'search_notes',
  'read_note',
  'read_notes_batch',
  'create_note',
  'update_note',
  'move_note',
  'delete_note',
]);

const parseToolName = (raw: string): ToolName | null =>
  TOOL_NAME_SET.has(raw) ? (raw as ToolName) : null;

type McpMethod =
  | 'initialize'
  | 'ping'
  | 'tools/list'
  | 'tools/call'
  | 'resources/list'
  | 'resources/templates/list'
  | 'resources/read';

const MCP_METHOD_SET = new Set<string>([
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/templates/list',
  'resources/read',
]);

const parseMcpMethod = (raw: string): McpMethod | null =>
  MCP_METHOD_SET.has(raw) ? (raw as McpMethod) : null;

const executeTool = (
  vault: Vault,
  scopes: readonly string[],
  name: ToolName,
  args: Record<string, unknown>,
): ToolCallResult => {
  if (WRITE_TOOLS.has(name) && !scopes.includes('notes:write')) {
    return errTool(`Insufficient scope: ${name} requires notes:write`);
  }

  switch (name) {
    case 'vault_overview': {
      const recentLimit = optInt(args.recent_limit, 'recent_limit');
      if (!recentLimit.ok) return errTool(`INVALID_ARGUMENT: ${recentLimit.error}`);
      return fromVault(vault.overview(recentLimit.value));
    }
    case 'list_notes': {
      const folder = optString(args.folder, 'folder');
      const recursive = optBool(args.recursive, 'recursive');
      const limit = optInt(args.limit, 'limit');
      if (!folder.ok) return errTool(`INVALID_ARGUMENT: ${folder.error}`);
      if (!recursive.ok) return errTool(`INVALID_ARGUMENT: ${recursive.error}`);
      if (!limit.ok) return errTool(`INVALID_ARGUMENT: ${limit.error}`);
      return fromVault(vault.listNotes({ folder: folder.value, recursive: recursive.value, limit: limit.value }));
    }
    case 'search_notes': {
      const query = optString(args.query, 'query');
      const folder = optString(args.folder, 'folder');
      const tag = optString(args.tag, 'tag');
      const regex = optBool(args.regex, 'regex');
      const limit = optInt(args.limit, 'limit');
      if (!query.ok) return errTool(`INVALID_ARGUMENT: ${query.error}`);
      if (!folder.ok) return errTool(`INVALID_ARGUMENT: ${folder.error}`);
      if (!tag.ok) return errTool(`INVALID_ARGUMENT: ${tag.error}`);
      if (!regex.ok) return errTool(`INVALID_ARGUMENT: ${regex.error}`);
      if (!limit.ok) return errTool(`INVALID_ARGUMENT: ${limit.error}`);
      return fromVault(
        vault.searchNotes({
          query: query.value,
          folder: folder.value,
          tag: tag.value,
          regex: regex.value,
          limit: limit.value,
        }),
      );
    }
    case 'read_note': {
      const path = reqString(args.path, 'path');
      const startLine = optInt(args.start_line, 'start_line');
      const endLine = optInt(args.end_line, 'end_line');
      if (!path.ok) return errTool(`INVALID_ARGUMENT: ${path.error}`);
      if (!startLine.ok) return errTool(`INVALID_ARGUMENT: ${startLine.error}`);
      if (!endLine.ok) return errTool(`INVALID_ARGUMENT: ${endLine.error}`);
      return fromVault(vault.readNote({ path: path.value, startLine: startLine.value, endLine: endLine.value }));
    }
    case 'read_notes_batch': {
      if (!isStringArray(args.paths)) {
        return errTool('INVALID_ARGUMENT: paths must be an array of strings');
      }
      return fromVault(vault.readNotesBatch({ paths: args.paths }));
    }
    case 'create_note': {
      const path = reqString(args.path, 'path');
      const content = reqString(args.content, 'content');
      const overwrite = optBool(args.overwrite, 'overwrite');
      if (!path.ok) return errTool(`INVALID_ARGUMENT: ${path.error}`);
      if (!content.ok) return errTool(`INVALID_ARGUMENT: ${content.error}`);
      if (!overwrite.ok) return errTool(`INVALID_ARGUMENT: ${overwrite.error}`);
      return fromVault(vault.createNote({ path: path.value, content: content.value, overwrite: overwrite.value }));
    }
    case 'update_note': {
      const path = reqString(args.path, 'path');
      const content = optString(args.content, 'content');
      const find = optString(args.find, 'find');
      const replace = optString(args.replace, 'replace');
      const replaceAll = optBool(args.replace_all, 'replace_all');
      const append = optString(args.append, 'append');
      if (!path.ok) return errTool(`INVALID_ARGUMENT: ${path.error}`);
      if (!content.ok) return errTool(`INVALID_ARGUMENT: ${content.error}`);
      if (!find.ok) return errTool(`INVALID_ARGUMENT: ${find.error}`);
      if (!replace.ok) return errTool(`INVALID_ARGUMENT: ${replace.error}`);
      if (!replaceAll.ok) return errTool(`INVALID_ARGUMENT: ${replaceAll.error}`);
      if (!append.ok) return errTool(`INVALID_ARGUMENT: ${append.error}`);
      return fromVault(
        vault.updateNote({
          path: path.value,
          content: content.value,
          find: find.value,
          replace: replace.value,
          replaceAll: replaceAll.value,
          append: append.value,
        }),
      );
    }
    case 'move_note': {
      const fromPath = reqString(args.from_path, 'from_path');
      const toPath = reqString(args.to_path, 'to_path');
      const overwrite = optBool(args.overwrite, 'overwrite');
      if (!fromPath.ok) return errTool(`INVALID_ARGUMENT: ${fromPath.error}`);
      if (!toPath.ok) return errTool(`INVALID_ARGUMENT: ${toPath.error}`);
      if (!overwrite.ok) return errTool(`INVALID_ARGUMENT: ${overwrite.error}`);
      return fromVault(vault.moveNote({ fromPath: fromPath.value, toPath: toPath.value, overwrite: overwrite.value }));
    }
    case 'delete_note': {
      const path = reqString(args.path, 'path');
      if (!path.ok) return errTool(`INVALID_ARGUMENT: ${path.error}`);
      return fromVault(vault.deleteNote({ path: path.value }));
    }
    default:
      return assertNever(name);
  }
};

export const dispatchMcp = (raw: unknown, ctx: DispatchContext): DispatchOutcome => {
  if (!isRecord(raw)) {
    return {
      kind: 'response',
      body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
    };
  }

  const id: JsonRpcId = typeof raw.id === 'string' || typeof raw.id === 'number' ? raw.id : null;
  if (raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
    return {
      kind: 'response',
      body: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } },
    };
  }

  const hasId = Object.hasOwn(raw, 'id') && raw.id !== undefined;
  const params: Record<string, unknown> = isRecord(raw.params) ? raw.params : {};

  if (!hasId) {
    return { kind: 'notification' };
  }

  const method = parseMcpMethod(raw.method);
  if (method === null) {
    return {
      kind: 'response',
      body: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${raw.method}` } },
    };
  }

  switch (method) {
    case 'initialize': {
      const requestedVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;
      return {
        kind: 'response',
        initialized: true,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
            instructions: SERVER_INSTRUCTIONS,
          },
        },
      };
    }

    case 'ping':
      return { kind: 'response', body: { jsonrpc: '2.0', id, result: {} } };

    case 'tools/list':
      return { kind: 'response', body: { jsonrpc: '2.0', id, result: { tools: TOOLS } } };

    case 'tools/call': {
      const rawToolName = typeof params.name === 'string' ? params.name : '';
      const toolName = parseToolName(rawToolName);
      if (toolName === null) {
        return {
          kind: 'response',
          body: { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${rawToolName}` } },
        };
      }
      const toolArgs: Record<string, unknown> = isRecord(params.arguments) ? params.arguments : {};
      const result = executeTool(ctx.vault, ctx.scopes, toolName, toolArgs);
      return { kind: 'response', body: { jsonrpc: '2.0', id, result } };
    }

    case 'resources/list': {
      const ovRes = ctx.vault.overview(10);
      if (!ovRes.ok) {
        return {
          kind: 'response',
          body: { jsonrpc: '2.0', id, error: { code: -32603, message: ovRes.error.message } },
        };
      }
      const resources: Record<string, unknown>[] = [];
      if (ovRes.value.indexContent !== null) {
        resources.push({
          uri: 'vault://_index.md',
          name: 'Vault Index',
          description: 'Top-level index of the Obsidian vault',
          mimeType: 'text/markdown',
        });
      }
      for (const note of ovRes.value.recentNotes) {
        if (note.path === '_index.md') continue;
        resources.push({
          uri: `vault://${note.path}`,
          name: note.title ?? note.path,
          description: `Modified ${note.modifiedAt}`,
          mimeType: 'text/markdown',
        });
      }
      return { kind: 'response', body: { jsonrpc: '2.0', id, result: { resources } } };
    }

    case 'resources/templates/list':
      return {
        kind: 'response',
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            resourceTemplates: [
              {
                uriTemplate: 'vault://{path}',
                name: 'Obsidian Vault Note',
                description: 'Read any markdown note by its vault-relative path',
                mimeType: 'text/markdown',
              },
            ],
          },
        },
      };

    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      if (!uri.startsWith('vault://')) {
        return {
          kind: 'response',
          body: { jsonrpc: '2.0', id, error: { code: -32602, message: 'URI must start with vault://' } },
        };
      }
      let relPath: string;
      try {
        relPath = decodeURIComponent(uri.slice('vault://'.length));
      } catch {
        return {
          kind: 'response',
          body: { jsonrpc: '2.0', id, error: { code: -32602, message: 'Malformed percent-encoding in URI' } },
        };
      }
      const noteRes = ctx.vault.readNote({ path: relPath });
      if (!noteRes.ok) {
        return {
          kind: 'response',
          body: { jsonrpc: '2.0', id, error: { code: -32602, message: noteRes.error.message } },
        };
      }
      return {
        kind: 'response',
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'text/markdown', text: noteRes.value.content }],
          },
        },
      };
    }

    default:
      return assertNever(method);
  }
};
