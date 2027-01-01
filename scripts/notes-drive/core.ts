// ─── The notes-drive mirror's pure decisions ──────────────────────────────────
//
// The vault (~/dev/notes/remotevault) is the source of truth. Google Drive holds a mirror of
// its markdown for Gemini, plus an Inbox folder for notes Gemini writes back. Nothing here
// touches disk, the network or the clock: the shell in main.ts does that.

/** One markdown note in the vault, identified by its vault-relative path. */
export type VaultNote = Readonly<{ path: string; sha1: string; bytes: number }>;

/** What the mirror knows about a note it put in Drive. */
export type MirroredNote = Readonly<{ id: string; sha1: string }>;

/** What the last runs did: Drive ids, keyed the way the vault names things. */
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

/** Which vault notes go to Drive: markdown, not hidden, and not the drained `inbox/` (it came from Drive). */
export const isMirrored = (path: string): boolean => {
  const parts = path.split('/');
  return path.endsWith('.md') && parts.every((p) => p !== '' && !p.startsWith('.')) && parts[0] !== 'inbox';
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
    .filter((dir) => !(dir in known))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
};

/** The vault path for a note Gemini wrote into the Drive Inbox: `inbox/2027-01-01-some-note.md`. */
export const inboxNotePath = (driveName: string, day: string): string => {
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

/** Frontmatter + body for a note drained out of the Drive Inbox; it belongs to the `inbox/` collection. */
export const renderDrainedNote = (title: string, text: string, day: string): string => {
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
