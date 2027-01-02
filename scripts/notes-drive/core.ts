// ─── The notes-drive mirror's pure decisions ──────────────────────────────────
//
// The vault (~/dev/notes/remotevault) is the source of truth. Google Drive holds a mirror of
// its markdown for Gemini, plus an Inbox folder for notes Gemini writes back. Nothing here
// touches disk, the network or the clock: the shell in main.ts does that.

/** One markdown note in the vault, identified by its vault-relative path. */
export type VaultNote = Readonly<{ path: string; sha1: string }>;

/** What the mirror knows about a note it put in Drive. */
export type MirroredNote = Readonly<{ id: string; sha1: string }>;

/** What the last runs did: vault-keyed folder and note ids, plus the Drive Inbox bookkeeping. */
export type MirrorMemory = Readonly<{
  /** Vault directory (`""` is the NotesSync root) → Drive folder id. */
  folders: Readonly<Record<string, string>>;
  /** Vault-relative path → the Drive file holding it. */
  notes: Readonly<Record<string, MirroredNote>>;
  /** Drive Inbox file id → the vault note written for it. */
  drained: Readonly<Record<string, string>>;
  /** The NotesSync/Inbox folder and its Processed subfolder. */
  inbox: Readonly<{ folder: string; processed: string }> | null;
}>;

export const emptyMemory: MirrorMemory = { folders: {}, notes: {}, drained: {}, inbox: null };

/** One Drive file, the fields the mirror reads. */
export type DriveFile = Readonly<{ id: string; name: string; mimeType: string }>;

export const isFolder = (file: DriveFile): boolean => file.mimeType === 'application/vnd.google-apps.folder';

const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
export const isGoogleDoc = (file: DriveFile): boolean => file.mimeType === GOOGLE_DOC_MIME;

const isGoogleWorkspaceFile = (file: DriveFile): boolean => file.mimeType.startsWith('application/vnd.google-apps.');

/** What the Inbox drain does with a Drive file: export a Doc, download its text, or leave it. */
export type InboxKind = 'doc' | 'text' | 'unsupported';
export const inboxKind = (file: DriveFile): InboxKind => {
  if (isGoogleDoc(file)) return 'doc';
  if (isGoogleWorkspaceFile(file)) return 'unsupported';
  if (file.mimeType.startsWith('text/') || /\.(md|markdown|txt)$/i.test(file.name)) return 'text';
  return 'unsupported';
};

/** A Google Doc exported for the vault: the markdown export, or the plain-text fallback. */
export type ExportedDoc = Readonly<{ format: 'markdown' | 'plain'; text: string }>;

/** The Drive calls the sync shell makes: a port, so tests can hand the shell a fake. */
export type DrivePort = Readonly<{
  listFolder: (folderId: string) => Promise<readonly DriveFile[]>;
  ensureFolder: (name: string, parentId: string) => Promise<string>;
  createMarkdown: (name: string, parentId: string, content: string) => Promise<string>;
  replaceContent: (id: string, content: string) => Promise<void>;
  moveFile: (id: string, fromParentId: string, toParentId: string) => Promise<void>;
  trashFile: (id: string) => Promise<void>;
  exportDoc: (id: string) => Promise<ExportedDoc>;
  downloadText: (id: string) => Promise<string>;
}>;

/** Vault paths that go to Drive: lowercase `.md`, no hidden or empty segment, and nothing under a root inbox. */
export const isMirrored = (path: string): boolean => {
  const parts = path.split('/');
  return (
    path.endsWith('.md') &&
    parts.every((p) => p !== '' && !p.startsWith('.')) &&
    parts[0]?.toLowerCase() !== 'inbox'
  );
};

export type MirrorPlan = Readonly<{
  /** New or changed notes, in path order. */
  upload: readonly VaultNote[];
  /** Notes gone from the vault, as [path, Drive file id]. */
  remove: readonly (readonly [path: string, id: string])[];
  unchanged: number;
}>;

/** New or changed notes go up; notes gone from the vault leave Drive. */
export const planMirror = (memory: MirrorMemory, notes: readonly VaultNote[]): MirrorPlan => {
  const present = new Set(notes.map((n) => n.path));
  const upload = notes
    .filter((n) => memory.notes[n.path]?.sha1 !== n.sha1)
    .sort((a, b) => a.path.localeCompare(b.path));
  const remove = Object.entries(memory.notes)
    .filter(([path]) => !present.has(path))
    .map(([path, m]) => [path, m.id] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return { upload, remove, unchanged: notes.length - upload.length };
};

/** The directories that must exist for [paths], shallowest first, skipping the [known] ones. */
export const missingFolders = (
  paths: readonly string[],
  known: Readonly<Record<string, string>>,
): readonly string[] => {
  const dirs = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }
  return [...dirs]
    .filter((dir) => !Object.hasOwn(known, dir))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
};

/** The vault path for a note Gemini wrote into the Drive Inbox: `inbox/2027-01-01-some-note.md`. */
export const inboxNotePath = (driveName: string, day: LocalDay): string => {
  const slug = driveName
    .replace(/\.(md|markdown|txt|docx?)$/i, '')
    .toLowerCase()
    // Letters NFKD does not split into a base letter plus marks.
    .replace(/æ/g, 'ae')
    .replace(/ø/g, 'o')
    .replace(/œ/g, 'oe')
    .replace(/ß/g, 'ss')
    .replace(/đ/g, 'd')
    .replace(/ł/g, 'l')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `inbox/${day}-${slug === '' ? 'note' : slug}.md`;
};

/** A drained note's filename must not collide with one already in the vault. */
export const uniquePath = (path: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(path)) return path;
  const stem = path.replace(/\.md$/, '');
  let n = 2;
  while (taken.has(`${stem}-${n}.md`)) n += 1;
  return `${stem}-${n}.md`;
};

/** A vault day, `YYYY-MM-DD` in the vault's timezone; the day stamped on drained Inbox notes. */
export type LocalDay = string & { readonly __brand: 'LocalDay' };

/** Parse a `YYYY-MM-DD` day. Anything else throws: a malformed day never becomes a vault path. */
export const parseLocalDay = (raw: string): LocalDay => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`not a YYYY-MM-DD day: ${JSON.stringify(raw)}`);
  return raw as LocalDay;
};

/** The vault's date for [date]: `YYYY-MM-DD` in [timeZone] (default: host local time), never UTC. */
export const localDay = (date: Date, timeZone?: string): LocalDay => {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(
    date,
  );
  const part = (type: 'year' | 'month' | 'day'): string => {
    const value = parts.find((p) => p.type === type)?.value;
    if (value === undefined) throw new Error(`Intl date part ${type} is missing`);
    return value;
  };
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}` as LocalDay;
};

/**
 * Google Docs' markdown export escapes the brackets and pipe of a wikilink (`\[\[a\|b\]\]`).
 * Undo that inside a complete wikilink only: an unclosed opener, escaped brackets inside a link, or
 * a link across a line break stay as they are, and a row whose trimmed text starts with `|` keeps
 * its `\|` (Obsidian tables need it).
 */
export const unescapeWikilinks = (markdown: string): string =>
  markdown
    .split('\n')
    .map((line) => {
      const inTable = line.trimStart().startsWith('|');
      return line.replace(/\\\[\\\[((?:(?!\\\[|\\\])[^\n])*?)\\\]\\\]/g, (_match, inner: string) =>
        `[[${inTable ? inner : inner.replace(/\\\|/g, '|')}]]`,
      );
    })
    .join('\n');

/** The vault text of an exported Google Doc: only the markdown export escapes wikilinks. */
export const exportedDocText = (doc: ExportedDoc): string =>
  doc.format === 'markdown' ? unescapeWikilinks(doc.text) : doc.text;

/** Frontmatter + body for a note drained out of the Drive Inbox; it belongs to the `inbox/` collection. */
export const renderDrainedNote = (title: string, text: string, day: LocalDay): string => {
  const cleanTitle = title.replace(/[\r\n]+/g, ' ').trim() || 'Gemini note';
  const body = text.replace(/\r\n/g, '\n').trim();
  return [
    '---',
    `title: ${JSON.stringify(cleanTitle)}`,
    `date: ${day}`,
    'tags: [inbox, gemini]',
    'up: "[[inbox/MOC]]"',
    '---',
    '',
    `# ${cleanTitle.replace(/#/g, '')}`,
    '',
    body,
    '',
  ].join('\n');
};

/** What the drain does with one Drive Inbox entry. */
export type InboxAction =
  | Readonly<{ kind: 'ignore' }>
  | Readonly<{ kind: 'skip-folder'; name: string }>
  | Readonly<{ kind: 'skip-unsupported'; file: DriveFile }>
  | Readonly<{ kind: 'retry-move'; file: DriveFile }>
  | Readonly<{ kind: 'drain-doc'; file: DriveFile; path: string }>
  | Readonly<{ kind: 'drain-text'; file: DriveFile; path: string }>;

/**
 * Decide what the drain does with [files], in listing order: the Processed folder is ignored, other
 * folders and unsupported files are skipped, an already-drained id is moved again, and the rest
 * drains to a unique `inbox/` path allocated across the whole batch.
 */
export const planInbox = (
  files: readonly DriveFile[],
  processedId: string,
  drained: Readonly<Record<string, string>>,
  taken: ReadonlySet<string>,
  day: LocalDay,
): readonly InboxAction[] => {
  const used = new Set(taken);
  const actions: InboxAction[] = [];
  for (const file of files) {
    if (isFolder(file)) {
      actions.push(file.id === processedId ? { kind: 'ignore' } : { kind: 'skip-folder', name: file.name });
      continue;
    }
    if (Object.hasOwn(drained, file.id)) {
      actions.push({ kind: 'retry-move', file });
      continue;
    }
    const kind = inboxKind(file);
    if (kind === 'unsupported') {
      actions.push({ kind: 'skip-unsupported', file });
      continue;
    }
    const path = uniquePath(inboxNotePath(file.name, day), used);
    used.add(path);
    actions.push({ kind: kind === 'doc' ? 'drain-doc' : 'drain-text', file, path });
  }
  return actions;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A flat string→string object, or null when it holds anything else. */
const stringRecord = (raw: unknown): Record<string, string> | null => {
  if (!isRecord(raw)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') return null;
    out[key] = value;
  }
  return out;
};

/**
 * Parse state.json. Malformed is null, never an empty memory: an empty memory re-uploads
 * everything and forgets which Inbox files were already drained.
 */
export const parseMemory = (raw: unknown): MirrorMemory | null => {
  if (!isRecord(raw)) return null;
  const { notes, inbox } = raw;
  const folders = stringRecord(raw.folders);
  const drained = stringRecord(raw.drained);
  if (folders === null || drained === null || !isRecord(notes)) return null;

  const noteMap: Record<string, MirroredNote> = {};
  for (const [key, value] of Object.entries(notes)) {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.sha1 !== 'string') return null;
    noteMap[key] = { id: value.id, sha1: value.sha1 };
  }

  let inboxValue: MirrorMemory['inbox'] = null;
  if (inbox !== null && inbox !== undefined) {
    if (!isRecord(inbox) || typeof inbox.folder !== 'string' || typeof inbox.processed !== 'string') {
      return null;
    }
    inboxValue = { folder: inbox.folder, processed: inbox.processed };
  }

  return { folders, notes: noteMap, drained, inbox: inboxValue };
};
