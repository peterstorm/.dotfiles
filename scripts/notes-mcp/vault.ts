// ─── Obsidian vault core: path safety, search, and atomic file operations ─────
//
// Operates strictly inside a single resolved vault directory (~/dev/notes/remotevault).
// Hidden entries (.obsidian, .git, .claude, .memory, etc.) and symlink escapes
// (including dangling symlinks) are unconditionally rejected so an LLM can read
// and write notes anywhere in the vault without touching sync metadata or files
// outside the vault.

import { randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';

export const MAX_NOTE_BYTES = 512 * 1024; // 512 KiB per note
export const MAX_BATCH_PATHS = 10;
export const MAX_BATCH_BYTES = 256 * 1024; // 256 KiB total per batch read
export const MAX_LIST_LIMIT = 1000;
export const MAX_SEARCH_LIMIT = 100;
export const MAX_REGEX_LENGTH = 200;

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export type VaultErrorCode = 'INVALID_PATH' | 'NOT_FOUND' | 'ALREADY_EXISTS' | 'TOO_LARGE' | 'INVALID_ARGUMENT';

export type VaultError = Readonly<{
  code: VaultErrorCode;
  message: string;
}>;

const vaultErr = (code: VaultErrorCode, message: string): Result<never, VaultError> => err({ code, message });

export type PathOptions = Readonly<{
  allowEmpty?: boolean;
  requireMarkdown?: boolean;
}>;

/**
 * Pure validation and normalization of a vault-relative path.
 * Rejects traversal, absolute paths, backslashes, control characters, and hidden segments.
 */
export const normalizeVaultPath = (raw: string, opts: PathOptions = {}): Result<string, VaultError> => {
  if (typeof raw !== 'string') return vaultErr('INVALID_PATH', 'Path must be a string');
  if (raw.includes('\0') || /[\r\n\t\x00-\x1f\x7f]/.test(raw)) {
    return vaultErr('INVALID_PATH', 'Path contains forbidden control characters');
  }
  if (raw.includes('\\')) {
    return vaultErr('INVALID_PATH', 'Path must use forward slashes (/)');
  }

  let trimmed = raw.trim();
  if (trimmed.startsWith('/')) {
    return vaultErr('INVALID_PATH', 'Path must be relative to the vault root');
  }
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);

  if (trimmed === '') {
    if (opts.allowEmpty && !opts.requireMarkdown) return ok('');
    return vaultErr('INVALID_PATH', 'Path must not be empty');
  }

  if (trimmed.length > 240) {
    return vaultErr('INVALID_PATH', 'Path exceeds maximum length (240 characters)');
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return vaultErr('INVALID_PATH', `Invalid path segment in ${JSON.stringify(raw)}`);
    }
    if (segment.startsWith('.')) {
      return vaultErr('INVALID_PATH', `Hidden path segment ${JSON.stringify(segment)} is not accessible`);
    }
  }

  const normalized = segments.join('/');
  if (opts.requireMarkdown && !normalized.toLowerCase().endsWith('.md')) {
    return vaultErr('INVALID_PATH', `Note path must end with .md: ${JSON.stringify(normalized)}`);
  }
  return ok(normalized);
};

export type NoteFrontmatter = Readonly<{
  title: string | null;
  tags: readonly string[];
  date: string | null;
}>;

const unquoteYaml = (raw: string): string => {
  if (raw.length >= 2 && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))) {
    return raw.slice(1, -1);
  }
  return raw;
};

const extractHeadingTitle = (content: string): string | null => {
  const withoutFm = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const m = withoutFm.match(/^#\s+(.+)$/m);
  return m?.[1]?.trim() ?? null;
};

/**
 * Parse YAML frontmatter title, date, and tags from a markdown note (pure, no YAML library).
 * Falls back to the first `#` heading when `title` is absent from frontmatter.
 */
export const parseFrontmatter = (content: string): NoteFrontmatter => {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { title: extractHeadingTitle(content), tags: [], date: null };

  const block = match[1] ?? '';
  const lines = block.split(/\r?\n/);
  let title: string | null = null;
  let date: string | null = null;
  const tags: string[] = [];
  let inTagsList = false;

  for (const line of lines) {
    if (inTagsList) {
      const item = line.match(/^\s+-\s+(.+?)\s*$/);
      if (item?.[1]) {
        tags.push(unquoteYaml(item[1]).replace(/^#/, ''));
        continue;
      }
      if (/^\s*$/.test(line)) continue;
      inTagsList = false;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, rawKey, rawVal] = kv;
    if (rawKey === undefined || rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    const val = rawVal.trim();

    if (key === 'title' && val !== '') {
      title = unquoteYaml(val);
    } else if (key === 'date' && val !== '') {
      date = unquoteYaml(val);
    } else if (key === 'tags') {
      if (val === '') {
        inTagsList = true;
      } else if (val.startsWith('[') && val.endsWith(']')) {
        const inner = val.slice(1, -1);
        for (const part of inner.split(',')) {
          const cleaned = unquoteYaml(part.trim()).replace(/^#/, '');
          if (cleaned !== '') tags.push(cleaned);
        }
      } else {
        for (const part of val.split(/[,\s]+/)) {
          const cleaned = unquoteYaml(part.trim()).replace(/^#/, '');
          if (cleaned !== '') tags.push(cleaned);
        }
      }
    }
  }

  return { title: title ?? extractHeadingTitle(content), tags, date };
};

export type NoteSummary = Readonly<{
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}>;

export type SearchMatch = Readonly<{
  line: number;
  snippet: string;
}>;

export type SearchHit = Readonly<{
  path: string;
  title: string | null;
  tags: readonly string[];
  matches: readonly SearchMatch[];
}>;

export type ReadNoteResult = Readonly<{
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  content: string;
}>;

export type VaultOverview = Readonly<{
  indexContent: string | null;
  totalNotes: number;
  folders: readonly Readonly<{ folder: string; noteCount: number }>[];
  recentNotes: readonly Readonly<{ path: string; title: string | null; modifiedAt: string }>[];
}>;

export type BatchNoteItem =
  | Readonly<{ path: string; ok: true; content: string; sizeBytes: number; modifiedAt: string }>
  | Readonly<{ path: string; ok: false; error: string }>;

export type Vault = Readonly<{
  overview: (recentLimit?: number) => Result<VaultOverview, VaultError>;
  listNotes: (params: { folder?: string; recursive?: boolean; limit?: number }) => Result<
    Readonly<{
      folder: string;
      folders: readonly string[];
      notes: readonly NoteSummary[];
      truncated: boolean;
    }>,
    VaultError
  >;
  searchNotes: (params: {
    query?: string;
    folder?: string;
    tag?: string;
    regex?: boolean;
    limit?: number;
  }) => Result<Readonly<{ hits: readonly SearchHit[]; truncated: boolean; skippedOversized: number }>, VaultError>;
  readNote: (params: { path: string; startLine?: number; endLine?: number }) => Result<ReadNoteResult, VaultError>;
  readNotesBatch: (params: { paths: readonly string[] }) => Result<readonly BatchNoteItem[], VaultError>;
  createNote: (params: { path: string; content: string; overwrite?: boolean }) => Result<
    Readonly<{ path: string; created: boolean; sizeBytes: number }>,
    VaultError
  >;
  updateNote: (params: {
    path: string;
    content?: string;
    find?: string;
    replace?: string;
    replaceAll?: boolean;
    append?: string;
  }) => Result<Readonly<{ path: string; sizeBytes: number; replacements?: number }>, VaultError>;
  moveNote: (params: { fromPath: string; toPath: string; overwrite?: boolean }) => Result<
    Readonly<{ fromPath: string; toPath: string }>,
    VaultError
  >;
  deleteNote: (params: { path: string }) => Result<Readonly<{ path: string; deleted: true }>, VaultError>;
}>;

type ResolvedPath = Readonly<{ rel: string; abs: string }>;

const lstatOrNull = (path: string): Stats | null => {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? null;
  } catch (statErr) {
    if (fsErrorCode(statErr) === 'ENOTDIR') return null;
    throw statErr;
  }
};

const fsErrorCode = (errValue: unknown): string | null => {
  if (typeof errValue === 'object' && errValue !== null && 'code' in errValue) {
    const c = (errValue as { code?: unknown }).code;
    return typeof c === 'string' ? c : null;
  }
  return null;
};

/**
 * Create a vault accessor pinned strictly to [vaultDir].
 * Every filesystem operation verifies symlink-free containment under realpath(vaultDir).
 */
export const createVault = (vaultDir: string): Vault => {
  const rootReal = realpathSync(vaultDir);

  /** Resolve a validated relative path and reject any symlink (including dangling symlinks) along any segment. */
  const resolveContained = (relPath: string): Result<string, VaultError> => {
    if (relPath === '') return ok(rootReal);
    const segments = relPath.split('/');
    let cursor = rootReal;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg === undefined) continue;
      cursor = join(cursor, seg);
      const st = lstatOrNull(cursor);
      if (st !== null) {
        if (st.isSymbolicLink()) {
          return vaultErr('INVALID_PATH', `Symbolic links are not permitted in vault path: ${relPath}`);
        }
        if (i < segments.length - 1 && !st.isDirectory()) {
          return vaultErr('INVALID_PATH', `Path traverses non-directory ancestor: ${relPath}`);
        }
      }
    }
    if (cursor !== rootReal && !cursor.startsWith(`${rootReal}${sep}`)) {
      return vaultErr('INVALID_PATH', `Path escapes vault root: ${relPath}`);
    }
    return ok(cursor);
  };

  const resolveNotePath = (rawPath: string): Result<ResolvedPath, VaultError> => {
    const relRes = normalizeVaultPath(rawPath, { requireMarkdown: true });
    if (!relRes.ok) return relRes;
    const absRes = resolveContained(relRes.value);
    if (!absRes.ok) return absRes;
    return ok({ rel: relRes.value, abs: absRes.value });
  };

  const ensureParentDir = (target: ResolvedPath): Result<string, VaultError> => {
    const parentAbs = dirname(target.abs);
    try {
      mkdirSync(parentAbs, { recursive: true });
    } catch (mkdirErr) {
      const code = fsErrorCode(mkdirErr);
      if (code === 'EEXIST' || code === 'ENOTDIR') {
        return vaultErr('INVALID_PATH', `Cannot create parent folder for ${target.rel}: ancestor is not a directory`);
      }
      throw mkdirErr;
    }
    const parentReal = realpathSync(parentAbs);
    if (parentReal !== rootReal && !parentReal.startsWith(`${rootReal}${sep}`)) {
      return vaultErr('INVALID_PATH', `Parent directory escapes vault root: ${target.rel}`);
    }
    return ok(target.abs);
  };

  const atomicWrite = (absPath: string, content: string): Result<number, VaultError> => {
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_NOTE_BYTES) {
      return vaultErr('TOO_LARGE', `Note content (${bytes} bytes) exceeds limit (${MAX_NOTE_BYTES} bytes)`);
    }
    const dir = dirname(absPath);
    const tmpName = `.notes-mcp-${randomBytes(8).toString('hex')}.tmp`;
    const tmpPath = join(dir, tmpName);
    try {
      writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o644 });
      renameSync(tmpPath, absPath);
      return ok(bytes);
    } catch (writeErr) {
      try {
        if (lstatOrNull(tmpPath) !== null) unlinkSync(tmpPath);
      } catch {
        // unread-failure: best-effort cleanup of temp file before rethrowing original write error
      }
      throw writeErr;
    }
  };

  const scanFolder = (
    baseRel: string,
    recursive: boolean,
  ): Result<Readonly<{ subFolders: readonly string[]; notes: readonly NoteSummary[] }>, VaultError> => {
    const startRes = resolveContained(baseRel);
    if (!startRes.ok) return startRes;
    const startAbs = startRes.value;
    const startStat = lstatOrNull(startAbs);
    if (startStat === null) {
      return vaultErr('NOT_FOUND', `Folder not found: ${baseRel || '/'}`);
    }
    if (!startStat.isDirectory()) {
      return vaultErr('INVALID_PATH', `Not a directory: ${baseRel}`);
    }

    const subFolders: string[] = [];
    const notes: NoteSummary[] = [];

    const visit = (absDir: string, relPrefix: string, isRoot: boolean): void => {
      let entries;
      try {
        entries = readdirSync(absDir, { withFileTypes: true });
      } catch (readErr) {
        if (fsErrorCode(readErr) === 'ENOENT') return;
        throw readErr;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const rel = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
        const abs = join(absDir, entry.name);
        if (entry.isDirectory()) {
          if (isRoot) subFolders.push(rel);
          if (recursive) visit(abs, rel, false);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          const st = lstatOrNull(abs);
          if (st !== null && st.isFile()) {
            notes.push({
              path: rel,
              sizeBytes: st.size,
              modifiedAt: st.mtime.toISOString(),
            });
          }
        }
      }
    };

    visit(startAbs, baseRel, true);
    subFolders.sort((a, b) => a.localeCompare(b));
    notes.sort((a, b) => a.path.localeCompare(b.path));
    return ok({ subFolders, notes });
  };

  const safeReadText = (
    absPath: string,
    relPath: string,
  ): Result<Readonly<{ content: string; sizeBytes: number; modifiedAt: string }>, VaultError> => {
    const st = lstatOrNull(absPath);
    if (st === null) {
      return vaultErr('NOT_FOUND', `Note not found: ${relPath}`);
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      return vaultErr('INVALID_PATH', `Not a regular file: ${relPath}`);
    }
    if (st.size > MAX_NOTE_BYTES) {
      return vaultErr(
        'TOO_LARGE',
        `Note ${relPath} is ${st.size} bytes, exceeding ${MAX_NOTE_BYTES} bytes limit`,
      );
    }
    try {
      return ok({
        content: readFileSync(absPath, 'utf8'),
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    } catch (readErr) {
      if (fsErrorCode(readErr) === 'ENOENT') {
        return vaultErr('NOT_FOUND', `Note not found: ${relPath}`);
      }
      throw readErr;
    }
  };

  const overview: Vault['overview'] = (recentLimit = 15) => {
    const cappedRecent = Math.max(1, Math.min(50, Math.floor(recentLimit)));
    const scanned = scanFolder('', true);
    if (!scanned.ok) return scanned;
    const all = scanned.value.notes;
    const folderCounts = new Map<string, number>();

    for (const note of all) {
      const slash = note.path.indexOf('/');
      const top = slash === -1 ? '(root)' : note.path.slice(0, slash);
      folderCounts.set(top, (folderCounts.get(top) ?? 0) + 1);
    }

    const folders = [...folderCounts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([folder, noteCount]) => ({ folder, noteCount }));

    const recentNotes = [...all]
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
      .slice(0, cappedRecent)
      .map((n) => {
        let title: string | null = null;
        if (n.sizeBytes <= MAX_NOTE_BYTES) {
          const readRes = safeReadText(join(rootReal, n.path), n.path);
          // unread-failure: note may have been deleted/renamed concurrently during overview scan
          if (readRes.ok) title = parseFrontmatter(readRes.value.content).title;
        }
        return { path: n.path, title, modifiedAt: n.modifiedAt };
      });

    let indexContent: string | null = null;
    const indexAbs = join(rootReal, '_index.md');
    const indexStat = lstatOrNull(indexAbs);
    if (indexStat !== null && !indexStat.isSymbolicLink()) {
      const indexRes = safeReadText(indexAbs, '_index.md');
      // unread-failure: _index.md is optional; oversized or unreadable index is omitted from overview
      if (indexRes.ok) indexContent = indexRes.value.content;
    }

    return ok({
      indexContent,
      totalNotes: all.length,
      folders,
      recentNotes,
    });
  };

  const listNotes: Vault['listNotes'] = ({ folder = '', recursive = true, limit = 200 }) => {
    const relRes = normalizeVaultPath(folder, { allowEmpty: true });
    if (!relRes.ok) return relRes;
    const scanned = scanFolder(relRes.value, recursive);
    if (!scanned.ok) return scanned;

    const cappedLimit = Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(limit)));
    const { subFolders, notes } = scanned.value;
    const truncated = notes.length > cappedLimit;
    return ok({
      folder: relRes.value,
      folders: subFolders,
      notes: truncated ? notes.slice(0, cappedLimit) : notes,
      truncated,
    });
  };

  const searchNotes: Vault['searchNotes'] = ({ query, folder = '', tag, regex = false, limit = 20 }) => {
    const cleanQuery = query?.trim() ?? '';
    const cleanTag = tag?.trim().replace(/^#/, '').toLowerCase() ?? '';
    if (cleanQuery === '' && cleanTag === '') {
      return vaultErr('INVALID_ARGUMENT', 'Provide at least one of query or tag');
    }
    if (regex && cleanQuery.length > MAX_REGEX_LENGTH) {
      return vaultErr('INVALID_ARGUMENT', `Regex query exceeds maximum length (${MAX_REGEX_LENGTH})`);
    }

    let matcher: ((text: string) => boolean) | null = null;
    if (cleanQuery !== '') {
      if (regex) {
        let re: RegExp;
        try {
          re = new RegExp(cleanQuery, 'i');
        } catch (regexErr) {
          return vaultErr('INVALID_ARGUMENT', `Invalid regular expression: ${String(regexErr)}`);
        }
        matcher = (text: string) => re.test(text);
      } else {
        const needle = cleanQuery.toLowerCase();
        matcher = (text: string) => text.toLowerCase().includes(needle);
      }
    }

    const relRes = normalizeVaultPath(folder, { allowEmpty: true });
    if (!relRes.ok) return relRes;
    const scanned = scanFolder(relRes.value, true);
    if (!scanned.ok) return scanned;

    const cappedLimit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(limit)));
    const hits: SearchHit[] = [];
    let truncated = false;
    let skippedOversized = 0;

    for (const note of scanned.value.notes) {
      if (note.sizeBytes > MAX_NOTE_BYTES) {
        skippedOversized += 1;
        continue;
      }
      const readRes = safeReadText(join(rootReal, note.path), note.path);
      if (!readRes.ok) {
        if (readRes.error.code === 'TOO_LARGE') skippedOversized += 1;
        continue;
      }
      const content = readRes.value.content;
      const fm = parseFrontmatter(content);

      if (cleanTag !== '') {
        const hasFmTag = fm.tags.some((t) => t.toLowerCase() === cleanTag || t.toLowerCase().startsWith(`${cleanTag}/`));
        const hasInlineTag = content.toLowerCase().includes(`#${cleanTag}`);
        if (!hasFmTag && !hasInlineTag) continue;
      }

      const matches: SearchMatch[] = [];
      let matched = matcher === null;
      if (matcher !== null) {
        if (matcher(note.path) || (fm.title !== null && matcher(fm.title))) {
          matched = true;
        }
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (line === undefined) continue;
          if (matcher(line)) {
            matched = true;
            if (matches.length < 3) {
              matches.push({ line: i + 1, snippet: line.trim().slice(0, 240) });
            }
          }
        }
      }

      if (matched) {
        if (hits.length >= cappedLimit) {
          truncated = true;
          break;
        }
        hits.push({
          path: note.path,
          title: fm.title,
          tags: fm.tags,
          matches,
        });
      }
    }

    return ok({ hits, truncated, skippedOversized });
  };

  const readNote: Vault['readNote'] = ({ path, startLine, endLine }) => {
    const target = resolveNotePath(path);
    if (!target.ok) return target;
    const readRes = safeReadText(target.value.abs, target.value.rel);
    if (!readRes.ok) return readRes;

    const { content, sizeBytes, modifiedAt } = readRes.value;
    const lines = content.split(/\r?\n/);
    const totalLines = lines.length;
    const s = startLine !== undefined ? Math.max(1, Math.floor(startLine)) : 1;
    const e = endLine !== undefined ? Math.min(totalLines, Math.floor(endLine)) : totalLines;
    if (s > e && totalLines > 0) {
      return vaultErr('INVALID_ARGUMENT', `start_line (${s}) exceeds end_line (${e})`);
    }
    return ok({
      path: target.value.rel,
      sizeBytes,
      modifiedAt,
      totalLines,
      startLine: s,
      endLine: Math.max(s, e),
      content: lines.slice(s - 1, e).join('\n'),
    });
  };

  const readNotesBatch: Vault['readNotesBatch'] = ({ paths }) => {
    if (paths.length === 0) {
      return vaultErr('INVALID_ARGUMENT', 'paths must be a non-empty array');
    }
    if (paths.length > MAX_BATCH_PATHS) {
      return vaultErr('INVALID_ARGUMENT', `At most ${MAX_BATCH_PATHS} paths may be read in one batch`);
    }
    let totalBytes = 0;
    const items: BatchNoteItem[] = paths.map((rawPath) => {
      const target = resolveNotePath(rawPath);
      if (!target.ok) return { path: rawPath, ok: false as const, error: target.error.message };
      const readRes = safeReadText(target.value.abs, target.value.rel);
      if (!readRes.ok) return { path: target.value.rel, ok: false as const, error: readRes.error.message };
      const { content, sizeBytes, modifiedAt } = readRes.value;
      if (totalBytes + sizeBytes > MAX_BATCH_BYTES) {
        return {
          path: target.value.rel,
          ok: false as const,
          error: `Skipped: batch response budget (${MAX_BATCH_BYTES} bytes) exceeded`,
        };
      }
      totalBytes += sizeBytes;
      return { path: target.value.rel, ok: true as const, content, sizeBytes, modifiedAt };
    });
    return ok(items);
  };

  const createNote: Vault['createNote'] = ({ path, content, overwrite = false }) => {
    const target = resolveNotePath(path);
    if (!target.ok) return target;
    const existingStat = lstatOrNull(target.value.abs);
    if (existingStat !== null && !overwrite) {
      return vaultErr(
        'ALREADY_EXISTS',
        `Note already exists: ${target.value.rel} (pass overwrite=true or use update_note)`,
      );
    }
    if (existingStat !== null && !existingStat.isFile()) {
      return vaultErr('INVALID_PATH', `Target is not a regular file: ${target.value.rel}`);
    }
    const dirRes = ensureParentDir(target.value);
    if (!dirRes.ok) return dirRes;
    const written = atomicWrite(dirRes.value, content);
    if (!written.ok) return written;
    return ok({ path: target.value.rel, created: existingStat === null, sizeBytes: written.value });
  };

  const updateNote: Vault['updateNote'] = ({ path, content, find, replace, replaceAll = false, append }) => {
    const target = resolveNotePath(path);
    if (!target.ok) return target;
    const existingRes = safeReadText(target.value.abs, target.value.rel);
    if (!existingRes.ok) return existingRes;

    const modes = [
      content !== undefined,
      find !== undefined || replace !== undefined,
      append !== undefined,
    ].filter(Boolean).length;
    if (modes !== 1) {
      return vaultErr(
        'INVALID_ARGUMENT',
        'Provide exactly one edit mode: content, (find + replace), or append',
      );
    }

    let nextContent: string;
    let replacements: number | undefined;

    if (content !== undefined) {
      nextContent = content;
    } else if (append !== undefined) {
      const prev = existingRes.value.content;
      const separator = prev === '' || prev.endsWith('\n') ? '' : '\n';
      nextContent = `${prev}${separator}${append}`;
    } else {
      if (typeof find !== 'string' || find === '' || typeof replace !== 'string') {
        return vaultErr('INVALID_ARGUMENT', 'find must be a non-empty string and replace must be a string');
      }
      const parts = existingRes.value.content.split(find);
      const count = parts.length - 1;
      if (count === 0) {
        return vaultErr('INVALID_ARGUMENT', `Target text not found in ${target.value.rel}`);
      }
      if (count > 1 && !replaceAll) {
        return vaultErr(
          'INVALID_ARGUMENT',
          `Target text matched ${count} times in ${target.value.rel}; provide more surrounding context or set replace_all=true`,
        );
      }
      // Literal replacement for both single-match (count === 1) and replaceAll: avoids String.prototype.replace '$' expansion.
      nextContent = parts.join(replace);
      replacements = count;
    }

    const written = atomicWrite(target.value.abs, nextContent);
    if (!written.ok) return written;
    return ok(
      replacements !== undefined
        ? { path: target.value.rel, sizeBytes: written.value, replacements }
        : { path: target.value.rel, sizeBytes: written.value },
    );
  };

  const moveNote: Vault['moveNote'] = ({ fromPath, toPath, overwrite = false }) => {
    const fromTarget = resolveNotePath(fromPath);
    if (!fromTarget.ok) return fromTarget;
    const toTarget = resolveNotePath(toPath);
    if (!toTarget.ok) return toTarget;
    if (fromTarget.value.rel === toTarget.value.rel) {
      return vaultErr('INVALID_ARGUMENT', 'from_path and to_path are identical');
    }
    const fromStat = lstatOrNull(fromTarget.value.abs);
    if (fromStat === null || !fromStat.isFile()) {
      return vaultErr('NOT_FOUND', `Source note not found: ${fromTarget.value.rel}`);
    }
    const toStat = lstatOrNull(toTarget.value.abs);
    if (toStat !== null && !overwrite) {
      return vaultErr(
        'ALREADY_EXISTS',
        `Destination already exists: ${toTarget.value.rel} (pass overwrite=true to replace)`,
      );
    }
    if (toStat !== null && !toStat.isFile()) {
      return vaultErr('INVALID_PATH', `Destination is not a regular file: ${toTarget.value.rel}`);
    }
    const destRes = ensureParentDir(toTarget.value);
    if (!destRes.ok) return destRes;
    renameSync(fromTarget.value.abs, destRes.value);
    return ok({ fromPath: fromTarget.value.rel, toPath: toTarget.value.rel });
  };

  const deleteNote: Vault['deleteNote'] = ({ path }) => {
    const target = resolveNotePath(path);
    if (!target.ok) return target;
    const st = lstatOrNull(target.value.abs);
    if (st === null || !st.isFile()) {
      return vaultErr('NOT_FOUND', `Note not found: ${target.value.rel}`);
    }
    try {
      unlinkSync(target.value.abs);
    } catch (unlinkErr) {
      if (fsErrorCode(unlinkErr) === 'ENOENT') {
        return vaultErr('NOT_FOUND', `Note not found: ${target.value.rel}`);
      }
      throw unlinkErr;
    }
    return ok({ path: target.value.rel, deleted: true });
  };

  return {
    overview,
    listNotes,
    searchNotes,
    readNote,
    readNotesBatch,
    createNote,
    updateNote,
    moveNote,
    deleteNote,
  };
};
