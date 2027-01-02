// Offline tests of scripts/notes-drive: the mirror's pure decisions, the sync shell against a
// fake Drive port and a temporary vault (including the failed-move retry path that once
// duplicated a drained note), and the Drive adapter's protocol against a fake fetch.
// Run: bun test tests/notes-drive.test.ts   (also a flake check: nix build .#checks.<system>.notes-drive)
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DriveFile,
  type DrivePort,
  emptyMemory,
  exportedDocText,
  inboxKind,
  inboxNotePath,
  isFolder,
  isGoogleDoc,
  isMirrored,
  localDay,
  missingFolders,
  parseLocalDay,
  parseMemory,
  planInbox,
  planMirror,
  renderDrainedNote,
  uniquePath,
  unescapeWikilinks,
  type LocalDay,
  type MirrorMemory,
  type VaultNote,
} from '../scripts/notes-drive/core.ts';
import { makeDrive } from '../scripts/notes-drive/drive.ts';
import { runSync } from '../scripts/notes-drive/main.ts';

const note = (path: string, sha1 = 'a'): VaultNote => ({ path, sha1 });

const day = (raw: string): LocalDay => parseLocalDay(raw);

const memory = (over: Partial<MirrorMemory> = {}): MirrorMemory => ({ ...emptyMemory, ...over });

const tempDirs = (): { vaultDir: string; stateDir: string } => {
  const root = mkdtempSync(join(tmpdir(), 'notes-drive-'));
  const vaultDir = join(root, 'vault');
  mkdirSync(vaultDir, { recursive: true });
  return { vaultDir, stateDir: join(root, 'state') };
};

describe('isMirrored', () => {
  test('mirrors lowercase markdown notes anywhere in the vault', () => {
    expect(isMirrored('_index.md')).toBe(true);
    expect(isMirrored('programming/tooling/merge-desk-workflow.md')).toBe(true);
    expect(isMirrored('inboxing/note.md')).toBe(true);
  });

  test('leaves out other extensions, hidden and empty segments, and a root inbox in any case', () => {
    expect(isMirrored('pastedImages/a.png')).toBe(false);
    expect(isMirrored('homelab/README.MD')).toBe(false);
    expect(isMirrored('.obsidian/notes.md')).toBe(false);
    expect(isMirrored('homelab/.archive/old.md')).toBe(false);
    expect(isMirrored('/a.md')).toBe(false);
    expect(isMirrored('a//b.md')).toBe(false);
    expect(isMirrored('inbox/2027-01-01-gemini.md')).toBe(false);
    expect(isMirrored('Inbox/2027-01-01-gemini.md')).toBe(false);
  });
});

describe('planMirror', () => {
  test('a first run uploads every note, in path order, and removes nothing', () => {
    const plan = planMirror(emptyMemory, [note('b.md', 'b'), note('a.md', 'a')]);
    expect(plan.upload.map((n) => n.path)).toEqual(['a.md', 'b.md']);
    expect(plan.remove).toEqual([]);
    expect(plan.unchanged).toBe(0);
  });

  test('an unchanged sha1 is not uploaded again', () => {
    const mem = memory({ notes: { 'a.md': { id: 'id-a', sha1: 'a' }, 'b.md': { id: 'id-b', sha1: 'old' } } });
    const plan = planMirror(mem, [note('a.md', 'a'), note('b.md', 'new')]);
    expect(plan.upload.map((n) => n.path)).toEqual(['b.md']);
    expect(plan.unchanged).toBe(1);
  });

  test('a note gone from the vault is removed by its Drive id', () => {
    const mem = memory({ notes: { 'a.md': { id: 'id-a', sha1: 'a' }, 'gone.md': { id: 'id-gone', sha1: 'g' } } });
    const plan = planMirror(mem, [note('a.md', 'a')]);
    expect(plan.remove).toEqual([['gone.md', 'id-gone']]);
    expect(plan.upload).toEqual([]);
  });
});

describe('missingFolders', () => {
  test('every ancestor, shallowest first, the root never in the list', () => {
    const dirs = missingFolders(['a/b/c.md', 'a/d.md', 'x.md'], {});
    expect(dirs).toEqual(['a', 'a/b']);
  });

  test('skips the folders already known', () => {
    const dirs = missingFolders(['a/b/c.md', 'a/d.md'], { a: 'id-a' });
    expect(dirs).toEqual(['a/b']);
  });

  test('a note at the vault root needs no folder', () => {
    expect(missingFolders(['_index.md'], {})).toEqual([]);
  });

  test('a prototype member is not a known folder', () => {
    expect(missingFolders(['constructor/a.md', 'toString.md'], {})).toEqual(['constructor']);
  });
});

describe('inboxNotePath', () => {
  test('a Drive name becomes a dated, lowercased vault note', () => {
    expect(inboxNotePath('Reading list — Søren Kierkegaard.md', day('2027-01-01'))).toBe(
      'inbox/2027-01-01-reading-list-soren-kierkegaard.md',
    );
  });

  test('an all-symbol name still yields a note', () => {
    expect(inboxNotePath('???', day('2027-01-01'))).toBe('inbox/2027-01-01-note.md');
  });

  test('a long name is cut to a sane length', () => {
    expect(inboxNotePath('x'.repeat(200) + '.md', day('2027-01-01')).length).toBeLessThanOrEqual('inbox/2027-01-01-'.length + 60 + 3);
  });
});

describe('uniquePath', () => {
  test('keeps a free name, numbers a taken one', () => {
    expect(uniquePath('inbox/a.md', new Set())).toBe('inbox/a.md');
    expect(uniquePath('inbox/a.md', new Set(['inbox/a.md']))).toBe('inbox/a-2.md');
    expect(uniquePath('inbox/a.md', new Set(['inbox/a.md', 'inbox/a-2.md']))).toBe('inbox/a-3.md');
  });
});

describe('renderDrainedNote', () => {
  test('frontmatter, title and body, with the title safe on one line', () => {
    const md = renderDrainedNote('My "title"\nline two', 'Body paragraph.\r\n\r\nSecond.  ', day('2027-01-01'));
    expect(md).toContain('title: "My \\"title\\" line two"');
    expect(md).toContain('date: 2027-01-01');
    expect(md).toContain('up: "[[inbox/MOC]]"');
    expect(md).toContain('# My "title" line two');
    expect(md).toContain('Body paragraph.\n\nSecond.');
    expect(md.endsWith('\n')).toBe(true);
  });

  test('an empty title falls back to a name', () => {
    expect(renderDrainedNote('  ', 'text', day('2027-01-01'))).toContain('# Gemini note');
  });
});

describe('exportedDocText', () => {
  test('unescapes a markdown export and leaves a plain one verbatim', () => {
    const escaped = 'see \\[\\[a/b\\|B\\]\\]';
    expect(exportedDocText({ format: 'markdown', text: escaped })).toBe('see [[a/b|B]]');
    expect(exportedDocText({ format: 'plain', text: escaped })).toBe(escaped);
  });
});

describe('unescapeWikilinks', () => {
  test('leaves plain text, real wikilinks, and escapes outside links alone', () => {
    expect(unescapeWikilinks('[[a|b]]')).toBe('[[a|b]]');
    expect(unescapeWikilinks('a [b] \\| c')).toBe('a [b] \\| c');
    expect(unescapeWikilinks('x \\[\\[a/b\\|B\\]\\] y')).toBe('x [[a/b|B]] y');
  });

  test('unescapes several links on a line and an alias-free one, keeping a pipe between them escaped', () => {
    expect(unescapeWikilinks('\\[\\[a\\]\\] \\| \\[\\[b\\|B\\]\\]')).toBe('[[a]] \\| [[b|B]]');
  });

  test('an unclosed opener does not swallow a following link', () => {
    expect(unescapeWikilinks('Use \\[\\[ and \\| like \\[\\[a\\|b\\]\\]')).toBe('Use \\[\\[ and \\| like [[a|b]]');
  });

  test('escaped brackets inside a link and a link across a newline stay as they are', () => {
    expect(unescapeWikilinks('\\[\\[note\\|Draft \\[v1\\]\\]\\]')).toBe('\\[\\[note\\|Draft \\[v1\\]\\]\\]');
    expect(unescapeWikilinks('\\[\\[note\\|a\\] b\\]\\]')).toBe('\\[\\[note\\|a\\] b\\]\\]');
    expect(unescapeWikilinks('\\[\\[open\nstill \\| text\\]\\]')).toBe('\\[\\[open\nstill \\| text\\]\\]');
  });

  test('a row whose trimmed text starts with | keeps its escaped pipe', () => {
    expect(unescapeWikilinks('| \\[\\[a\\|B\\]\\] |')).toBe('| [[a\\|B]] |');
  });

  test('only a table row keeps its pipe in a multi-line document, indented rows too', () => {
    const doc = 'Prose \\[\\[prose/a\\|A\\]\\]\n  | \\[\\[row/b\\|B\\]\\] |\nMore \\[\\[prose/c\\|C\\]\\]';
    expect(unescapeWikilinks(doc)).toBe('Prose [[prose/a|A]]\n  | [[row/b\\|B]] |\nMore [[prose/c|C]]');
  });
});

describe('localDay', () => {
  test('formats the date in the given timezone, not UTC', () => {
    expect(localDay(new Date('2027-01-01T23:30:00Z'), 'Europe/Copenhagen')).toBe('2027-01-02');
    expect(localDay(new Date('2027-01-02T00:30:00Z'), 'America/Los_Angeles')).toBe('2027-01-01');
    expect(localDay(new Date('2027-12-31T23:59:00Z'), 'Pacific/Kiritimati')).toBe('2028-01-01');
  });

  test('uses the host local date when timeZone is omitted', () => {
    expect(localDay(new Date(2027, 5, 15, 0, 30))).toBe('2027-06-15');
    expect(localDay(new Date(2027, 11, 31, 23, 59))).toBe('2027-12-31');
  });

  test('omitted timeZone follows the process TZ, not UTC', () => {
    const core = new URL('../scripts/notes-drive/core.ts', import.meta.url).pathname;
    const script = `import { localDay } from ${JSON.stringify(core)}; process.stdout.write(localDay(new Date('2027-01-01T23:30:00Z')))`;
    const out = spawnSync('bun', ['-e', script], { env: { ...process.env, TZ: 'Europe/Copenhagen' }, encoding: 'utf8' });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe('2027-01-02');
  });

  test('throws on an invalid date instead of formatting NaN', () => {
    expect(() => localDay(new Date('nope'))).toThrow();
  });
});

describe('Drive file classification', () => {
  const file = (mimeType: string, name = 'x'): DriveFile => ({ id: 'id', name, mimeType });

  test('folders and Google Docs are recognised by mime type', () => {
    expect(isFolder(file('application/vnd.google-apps.folder'))).toBe(true);
    expect(isFolder(file('text/markdown', 'a.md'))).toBe(false);
    expect(isGoogleDoc(file('application/vnd.google-apps.document'))).toBe(true);
    expect(isGoogleDoc(file('text/plain'))).toBe(false);
  });

  test('the inbox drain reads Docs, text and .md, and leaves the rest', () => {
    expect(inboxKind(file('application/vnd.google-apps.document'))).toBe('doc');
    expect(inboxKind(file('text/markdown', 'a.md'))).toBe('text');
    expect(inboxKind(file('text/plain', 'a.txt'))).toBe('text');
    expect(inboxKind(file('application/octet-stream', 'a.md'))).toBe('text');
    expect(inboxKind(file('application/pdf', 'a.pdf'))).toBe('unsupported');
    expect(inboxKind(file('image/png', 'a.png'))).toBe('unsupported');
    expect(inboxKind(file('application/vnd.google-apps.spreadsheet', 'a.md'))).toBe('unsupported');
  });
});

describe('planInbox', () => {
  const folder = (id: string, name: string): DriveFile => ({ id, name, mimeType: 'application/vnd.google-apps.folder' });
  const doc = (id: string, name: string): DriveFile => ({ id, name, mimeType: 'application/vnd.google-apps.document' });

  test('classifies every entry in order and allocates unique paths across the batch', () => {
    const files: DriveFile[] = [
      folder('processed-folder', 'Processed'),
      folder('other-folder', 'Sub'),
      doc('done-doc', 'Done'),
      { id: 'pdf', name: 'scan.pdf', mimeType: 'application/pdf' },
      doc('new-doc', 'Idea'),
      { id: 'new-md', name: 'Idea.md', mimeType: 'text/markdown' },
    ];
    const actions = planInbox(
      files,
      'processed-folder',
      { 'done-doc': 'inbox/2027-01-01-done.md' },
      new Set(['inbox/2027-01-01-idea.md']),
      day('2027-01-01'),
    );
    expect(actions).toEqual([
      { kind: 'ignore' },
      { kind: 'skip-folder', name: 'Sub' },
      { kind: 'retry-move', file: files[2] },
      { kind: 'skip-unsupported', file: files[3] },
      { kind: 'drain-doc', file: files[4], path: 'inbox/2027-01-01-idea-2.md' },
      { kind: 'drain-text', file: files[5], path: 'inbox/2027-01-01-idea-3.md' },
    ]);
  });
});

describe('parseMemory', () => {
  test('accepts what saveMemory writes', () => {
    const mem = memory({
      folders: { '': 'root-id', programming: 'p-id' },
      notes: { 'a.md': { id: 'id-a', sha1: 'a' } },
      drained: { 'drive-id': 'inbox/2027-01-01-x.md' },
      inbox: { folder: 'inbox-id', processed: 'processed-id' },
    });
    expect(parseMemory(JSON.parse(JSON.stringify(mem)))).toEqual(mem);
  });

  test('a memory without an inbox is still a memory', () => {
    const mem = memory();
    expect(parseMemory(JSON.parse(JSON.stringify(mem)))).toEqual(mem);
  });

  test('refuses every shape it did not write', () => {
    const good = JSON.parse(JSON.stringify(memory({ notes: { 'a.md': { id: 'id-a', sha1: 'a' } } })));
    expect(parseMemory(null)).toBeNull();
    expect(parseMemory([])).toBeNull();
    expect(parseMemory('{}')).toBeNull();
    expect(parseMemory({ ...good, folders: { '': 7 } })).toBeNull();
    expect(parseMemory({ ...good, notes: { 'a.md': { id: 'id-a' } } })).toBeNull();
    expect(parseMemory({ ...good, drained: { 'drive-id': 7 } })).toBeNull();
    expect(parseMemory({ ...good, inbox: { folder: 'x' } })).toBeNull();
    expect(parseMemory({ ...good, inbox: 'nope' })).toBeNull();
  });
});

/** A DrivePort fake: vault folders are flat, and the Inbox has files that a move takes to Processed. */
const fakeDrive = (
  inboxFiles: DriveFile[] = [],
  texts: Readonly<Record<string, string>> = {},
  options: { failMoves?: number; plainDocs?: readonly string[] } = {},
) => {
  const created = new Map<string, string[]>(); // parent folder id -> file ids in it
  const contents = new Map<string, string>(Object.entries(texts));
  const inbox = [...inboxFiles];
  const processed: DriveFile[] = [];
  let failMoves = options.failMoves ?? 0;
  let names = 0;

  const port: DrivePort = {
    listFolder: async (folderId) => {
      if (folderId === 'inbox-folder') return [...inbox];
      const ids = created.get(folderId) ?? [];
      return ids.map((id, i) => ({ id, name: `file-${i}.md`, mimeType: 'text/markdown' }));
    },
    ensureFolder: async (name, parentId) => {
      if (name === 'NotesSync') return 'notes-root';
      if (name === 'Inbox') return 'inbox-folder';
      if (name === 'Processed') return 'processed-folder';
      return `${parentId}/${name}`;
    },
    createMarkdown: async (name, parentId, content) => {
      const id = `new-${(names += 1)}-${name}`;
      created.set(parentId, [...(created.get(parentId) ?? []), id]);
      contents.set(id, content);
      return id;
    },
    replaceContent: async (id, content) => {
      contents.set(id, content);
    },
    moveFile: async (id, from, to) => {
      if (failMoves > 0) {
        failMoves -= 1;
        throw new Error('move failed');
      }
      if (from !== 'inbox-folder' || to !== 'processed-folder') throw new Error('unexpected move');
      const at = inbox.findIndex((f) => f.id === id);
      if (at === -1) throw new Error(`no such inbox file: ${id}`);
      const [file] = inbox.splice(at, 1);
      if (file !== undefined) processed.push(file);
    },
    trashFile: async (id) => {
      contents.delete(id);
    },
    exportDoc: async (id) => {
      const text = contents.get(id);
      if (text === undefined) throw new Error(`no doc text for ${id}`);
      // The raw export, as the Drive adapter returns it: runSync decides what to do with the escapes.
      return { format: options.plainDocs?.includes(id) === true ? 'plain' : 'markdown', text };
    },
    downloadText: async (id) => {
      const text = contents.get(id);
      if (text === undefined) throw new Error(`no text for ${id}`);
      return text;
    },
  };
  return { port, processed, contents, created };
};

describe('runSync against a fake Drive', () => {
  test('mirrors new notes, leaves unchanged ones, and trashes removed ones', async () => {
    const { vaultDir, stateDir } = tempDirs();
    writeFileSync(join(vaultDir, 'a.md'), 'alpha');
    mkdirSync(join(vaultDir, 'b'));
    writeFileSync(join(vaultDir, 'b/c.md'), 'charlie');
    writeFileSync(join(vaultDir, 'note.png'), 'not markdown');
    const fake = fakeDrive();

    const first = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') });
    expect(first).toBe('mirror: 2 up, 0 removed, 0 unchanged; inbox: 0 drained, 0 skipped');

    const second = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') });
    expect(second).toBe('mirror: 0 up, 0 removed, 2 unchanged; inbox: 0 drained, 0 skipped');

    rmSync(join(vaultDir, 'a.md'));
    const third = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') });
    expect(third).toBe('mirror: 0 up, 1 removed, 1 unchanged; inbox: 0 drained, 0 skipped');
  });

  test('a failed Inbox move leaves the note recorded, so the retry moves it instead of writing a duplicate', async () => {
    const { vaultDir, stateDir } = tempDirs();
    const fake = fakeDrive(
      [{ id: 'doc-1', name: 'Idea', mimeType: 'application/vnd.google-apps.document' }],
      { 'doc-1': 'Body of the idea.' },
      { failMoves: 1 },
    );

    await expect(runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') })).rejects.toThrow(
      'move failed',
    );
    expect(readdirSync(join(vaultDir, 'inbox'))).toEqual(['2027-01-01-idea.md']);
    const afterFailure = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
    expect(afterFailure.drained['doc-1']).toBe('inbox/2027-01-01-idea.md');

    const second = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') });
    expect(second).toBe('mirror: 0 up, 0 removed, 0 unchanged; inbox: 0 drained, 0 skipped');
    expect(readdirSync(join(vaultDir, 'inbox'))).toEqual(['2027-01-01-idea.md']);
    expect(fake.processed.map((f) => f.id)).toEqual(['doc-1']);
    expect(readFileSync(join(vaultDir, 'inbox/2027-01-01-idea.md'), 'utf8')).toContain('Body of the idea.');
  });

  test('drains a text file and an unsupported file is skipped, left in the Inbox, and logged', async () => {
    const { vaultDir, stateDir } = tempDirs();
    const fake = fakeDrive(
      [
        { id: 'txt-1', name: 'Notes.md', mimeType: 'text/markdown' },
        { id: 'bin-1', name: 'scan.pdf', mimeType: 'application/pdf' },
      ],
      { 'txt-1': 'from a markdown file' },
    );
    const summary = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-01-01') });
    expect(summary).toBe('mirror: 0 up, 0 removed, 0 unchanged; inbox: 1 drained, 1 skipped');
    expect(readdirSync(join(vaultDir, 'inbox'))).toEqual(['2027-01-01-notes.md']);
    expect(fake.processed.map((f) => f.id)).toEqual(['txt-1']);
  });

  test('a Google Doc wikilink is unescaped on drain, a raw markdown file keeps its escapes', async () => {
    const { vaultDir, stateDir } = tempDirs();
    const fake = fakeDrive(
      [
        { id: 'doc-links', name: 'Links doc', mimeType: 'application/vnd.google-apps.document' },
        { id: 'raw-links', name: 'Links raw.md', mimeType: 'text/markdown' },
      ],
      { 'doc-links': 'see \\[\\[a/b\\|B\\]\\]', 'raw-links': 'see \\[\\[c/d\\|D\\]\\]' },
    );
    const summary = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-02-03') });
    expect(summary).toBe('mirror: 0 up, 0 removed, 0 unchanged; inbox: 2 drained, 0 skipped');
    expect(readFileSync(join(vaultDir, 'inbox/2027-02-03-links-doc.md'), 'utf8')).toContain('see [[a/b|B]]');
    expect(readFileSync(join(vaultDir, 'inbox/2027-02-03-links-raw.md'), 'utf8')).toContain('see \\[\\[c/d\\|D\\]\\]');
  });

  test('a Doc whose markdown export fell back to plain text is written verbatim', async () => {
    const { vaultDir, stateDir } = tempDirs();
    const fake = fakeDrive(
      [{ id: 'doc-plain', name: 'Plain doc', mimeType: 'application/vnd.google-apps.document' }],
      { 'doc-plain': 'see \\[\\[a/b\\|B\\]\\]' },
      { plainDocs: ['doc-plain'] },
    );
    const summary = await runSync({ drive: fake.port, vaultDir, stateDir, today: day('2027-02-03') });
    expect(summary).toBe('mirror: 0 up, 0 removed, 0 unchanged; inbox: 1 drained, 0 skipped');
    expect(readFileSync(join(vaultDir, 'inbox/2027-02-03-plain-doc.md'), 'utf8')).toContain('see \\[\\[a/b\\|B\\]\\]');
  });
});

/** A fetch that answers a queue of responses and records each URL. */
const fakeFetch = (answers: readonly Response[]) => {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    urls.push(String(input));
    const next = answers.shift();
    if (next === undefined) throw new Error(`fake fetch ran out at ${String(input)}`);
    return next;
  }) as typeof fetch;
  return { impl, urls };
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const creds = { clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token' };
const token = (): Response => json({ access_token: 'access', expires_in: 3600 });

describe('makeDrive against a fake fetch', () => {
  test('listFolder follows nextPageToken and escapes a quote in the folder id', async () => {
    const { impl, urls } = fakeFetch([
      token(),
      json({ files: [{ id: 'a', name: 'A.md', mimeType: 'text/markdown' }], nextPageToken: 'page-2' }),
      json({ files: [{ id: 'b', name: 'B.md', mimeType: 'text/markdown' }] }),
    ]);
    const files = await makeDrive(creds, impl).listFolder("x'y");
    expect(files.map((f) => f.id)).toEqual(['a', 'b']);
    const firstQuery = new URL(urls[1] ?? '').searchParams.get('q');
    expect(firstQuery).toBe(`'x\\'y' in parents and trashed = false`);
    expect(new URL(urls[2] ?? '').searchParams.get('pageToken')).toBe('page-2');
  });

  test('a 401 refreshes the token once and repeats the call', async () => {
    const { impl } = fakeFetch([
      token(),
      json({ error: { message: 'expired' } }, 401),
      json({ access_token: 'fresh', expires_in: 3600 }),
      json({ files: [] }),
    ]);
    const files = await makeDrive(creds, impl).listFolder('folder-id');
    expect(files).toEqual([]);
  });

  test('exportDoc falls back to text/plain on a 400', async () => {
    const { impl, urls } = fakeFetch([
      token(),
      json({ error: { message: 'bad mime' } }, 400),
      new Response('plain text body', { status: 200 }),
    ]);
    const doc = await makeDrive(creds, impl).exportDoc('doc-id');
    expect(doc).toEqual({ format: 'plain', text: 'plain text body' });
    expect(urls[1]).toContain('mimeType=text%2Fmarkdown');
    expect(urls[2]).toContain('mimeType=text%2Fplain');
  });

  test('exportDoc reports the format and leaves the text verbatim', async () => {
    const escaped = 'see \\[\\[a\\|B\\]\\]';
    const markdown = makeDrive(creds, fakeFetch([token(), new Response(escaped, { status: 200 })]).impl);
    expect(await markdown.exportDoc('doc-id')).toEqual({ format: 'markdown', text: escaped });
    const plain = makeDrive(
      creds,
      fakeFetch([token(), json({ error: { message: 'bad mime' } }, 400), new Response(escaped, { status: 200 })]).impl,
    );
    expect(await plain.exportDoc('doc-id')).toEqual({ format: 'plain', text: escaped });
  });

  test('downloadText reads alt=media and keeps escaped wikilinks verbatim', async () => {
    const escaped = 'see \\[\\[c/d\\|D\\]\\]';
    const { impl, urls } = fakeFetch([token(), new Response(escaped, { status: 200 })]);
    expect(await makeDrive(creds, impl).downloadText('file-id')).toBe(escaped);
    expect(urls[1]).toContain('/files/file-id?alt=media');
  });

  test('concurrent requests share one token refresh', async () => {
    const { impl, urls } = fakeFetch([token(), json({ files: [] }), json({ files: [] })]);
    const drive = makeDrive(creds, impl);
    await Promise.all([drive.listFolder('a'), drive.listFolder('b')]);
    expect(urls.filter((u) => u.includes('oauth2.googleapis.com'))).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/drive/v3/files'))).toHaveLength(2);
  });

  test('a token reply that is not JSON says so instead of HTTP 200', async () => {
    const { impl } = fakeFetch([new Response('<html>nope</html>', { status: 200 })]);
    await expect(makeDrive(creds, impl).listFolder('folder-id')).rejects.toThrow('unreadable token reply');
  });

  test('createMarkdown sends multipart metadata and the content', async () => {
    let sent = '';
    let type = '';
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('oauth2.googleapis.com')) return token();
      sent = String(init?.body ?? '');
      type = new Headers(init?.headers).get('content-type') ?? '';
      return json({ id: 'created-id' });
    }) as typeof fetch;
    const id = await makeDrive(creds, impl).createMarkdown('a.md', 'folder-id', '# Hello');
    expect(id).toBe('created-id');
    expect(type).toMatch(/^multipart\/related; boundary=/);
    expect(sent).toContain('"name":"a.md"');
    expect(sent).toContain('"mimeType":"text/markdown"');
    expect(sent).toContain('# Hello');
  });

  test('a malformed list page is an error, never an empty folder', async () => {
    const { impl } = fakeFetch([token(), json({ files: [{ id: 'no-name' }] })]);
    await expect(makeDrive(creds, impl).listFolder('folder-id')).rejects.toThrow('unexpected file shape');
  });
});
