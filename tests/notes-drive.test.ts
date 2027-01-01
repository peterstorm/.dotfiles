// Offline tests of scripts/notes-drive: which vault notes go to Drive, what a run plans to
// upload and remove, the folders that must exist first, how an Inbox note becomes a vault
// note, and that a malformed state file is refused rather than read as an empty memory.
// Run: bun test tests/notes-drive.test.ts   (also a flake check: nix build .#checks.<system>.notes-drive)
import { describe, expect, test } from 'bun:test';
import {
  emptyMemory,
  inboxNotePath,
  isMirrored,
  missingFolders,
  parseMemory,
  planMirror,
  renderDrainedNote,
  uniquePath,
  type MirrorMemory,
  type VaultNote,
} from '../scripts/notes-drive/core.ts';

const note = (path: string, sha1 = 'a'): VaultNote => ({ path, sha1, bytes: 10 });

const memory = (over: Partial<MirrorMemory> = {}): MirrorMemory => ({ ...emptyMemory, ...over });

describe('isMirrored', () => {
  test('mirrors markdown notes anywhere in the vault', () => {
    expect(isMirrored('_index.md')).toBe(true);
    expect(isMirrored('programming/tooling/merge-desk-workflow.md')).toBe(true);
  });

  test('leaves out non-markdown, hidden folders and the drained inbox', () => {
    expect(isMirrored('pastedImages/a.png')).toBe(false);
    expect(isMirrored('homelab/README.MD')).toBe(false);
    expect(isMirrored('.obsidian/workspace.json')).toBe(false);
    expect(isMirrored('homelab/.draft.md')).toBe(false);
    expect(isMirrored('inbox/2027-01-01-gemini.md')).toBe(false);
    expect(isMirrored('inboxing/note.md')).toBe(true);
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
});

describe('inboxNotePath', () => {
  test('a Drive name becomes a dated, lowercased vault note', () => {
    expect(inboxNotePath('Reading list — Søren Kierkegaard.md', '2027-01-01')).toBe(
      'inbox/2027-01-01-reading-list-soren-kierkegaard.md',
    );
  });

  test('an all-symbol name still yields a note', () => {
    expect(inboxNotePath('???', '2027-01-01')).toBe('inbox/2027-01-01-note.md');
  });

  test('a long name is cut to a sane length', () => {
    expect(inboxNotePath('x'.repeat(200) + '.md', '2027-01-01').length).toBeLessThanOrEqual('inbox/2027-01-01-'.length + 60 + 3);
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
    const md = renderDrainedNote('My "title"\nline two', 'Body paragraph.\r\n\r\nSecond.  ', '2027-01-01');
    expect(md).toContain('title: "My \\"title\\" line two"');
    expect(md).toContain('date: 2027-01-01');
    expect(md).toContain('up: "[[inbox/MOC]]"');
    expect(md).toContain('# My "title" line two');
    expect(md).toContain('Body paragraph.\n\nSecond.');
    expect(md.endsWith('\n')).toBe(true);
  });

  test('an empty title falls back to a name', () => {
    expect(renderDrainedNote('  ', 'text', '2027-01-01')).toContain('# Gemini note');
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
