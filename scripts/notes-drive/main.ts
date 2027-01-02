#!/usr/bin/env bun
// ─── notes-drive: vault → Google Drive mirror, Drive Inbox → vault ──────────────
//
// Runs on a homelab systemd user timer. Reads the OAuth grant from the sops template's
// environment file (NOTES_DRIVE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN), prints a final
// summary line plus one line per skipped Inbox item. The vault is the source of truth: Drive
// holds a mirror for Gemini (NotesSync/) and an Inbox (NotesSync/Inbox/) Gemini writes into;
// drained Inbox files land in the vault's inbox/ collection.
//
// runSync takes its Drive port, vault directory, state directory and date as parameters, so
// tests in tests/notes-drive.test.ts hand it a fake and a temp vault.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  emptyMemory,
  exportedDocText,
  isFolder,
  isMirrored,
  localDay,
  missingFolders,
  parseMemory,
  planInbox,
  planMirror,
  renderDrainedNote,
  type DrivePort,
  type InboxAction,
  type LocalDay,
  type MirrorMemory,
  type MirroredNote,
  type VaultNote,
} from './core.ts';
import { makeDrive } from './drive.ts';

const log = (line: string): void => {
  process.stdout.write(`[notes-drive] ${line}\n`);
};

const env = (name: string): string => {
  const value = process.env[name]?.trim();
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

/** A missing file is a first run; a malformed one is an error — guessing would re-upload and forget drained ids. */
const readMemory = (stateDir: string): MirrorMemory => {
  const path = join(stateDir, 'state.json');
  if (!existsSync(path)) return emptyMemory;
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const parsed = parseMemory(raw);
  if (parsed === null) throw new Error(`${path} is not a notes-drive memory file; refusing to guess`);
  return parsed;
};

const saveMemory = (stateDir: string, memory: MirrorMemory): void => {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = join(stateDir, 'state.json');
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(memory, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
};

/** Every mirrorable vault note, hashed. Never descends into hidden folders or a root inbox/. */
const walkVault = (dir: string, prefix: string): VaultNote[] => {
  const notes: VaultNote[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (rel.toLowerCase() !== 'inbox') notes.push(...walkVault(full, rel));
    } else if (entry.isFile() && isMirrored(rel)) {
      const sha1 = createHash('sha1').update(readFileSync(full)).digest('hex');
      notes.push({ path: rel, sha1 });
    }
  }
  return notes;
};

/** Run [work] over [items] with at most [size] in flight; items are claimed in index order and complete concurrently. */
const inPool = async <T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, () => worker()));
};

const lastSegment = (path: string): string => (path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path);
const parentKey = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

const assertNever = (value: never): never => {
  throw new Error(`unreachable inbox action: ${JSON.stringify(value)}`);
};

/** The text of a draining Inbox entry; a Doc whose markdown export fell back to plain text is logged. */
const readInboxText = async (
  drive: DrivePort,
  action: Extract<InboxAction, { kind: 'drain-doc' | 'drain-text' }>,
): Promise<string> => {
  switch (action.kind) {
    case 'drain-doc': {
      const doc = await drive.exportDoc(action.file.id);
      if (doc.format === 'plain') log(`inbox: ${action.file.name} exported as plain text (markdown export refused)`);
      return exportedDocText(doc);
    }
    case 'drain-text':
      return drive.downloadText(action.file.id);
    default:
      return assertNever(action);
  }
};

export type SyncDeps = Readonly<{
  drive: DrivePort;
  vaultDir: string;
  stateDir: string;
  /** The day stamped on drained Inbox notes. */
  today: LocalDay;
}>;

/** One sync run: mirror the vault to Drive, then drain the Drive Inbox into the vault. Returns the summary line. */
export const runSync = async (deps: SyncDeps): Promise<string> => {
  const { drive, vaultDir, stateDir, today } = deps;
  const memory = readMemory(stateDir);

  // Null-prototype maps: a vault folder named `constructor` must not read a prototype member as a Drive id.
  const folders = Object.assign(Object.create(null), memory.folders) as Record<string, string>;
  const notes = Object.assign(Object.create(null), memory.notes) as Record<string, MirroredNote>;
  const drained = Object.assign(Object.create(null), memory.drained) as Record<string, string>;
  let inbox = memory.inbox;
  const snapshot = (): MirrorMemory => ({ folders, notes, drained, inbox });

  const rootId = folders[''] ?? (await drive.ensureFolder('NotesSync', 'root'));
  folders[''] = rootId;
  if (inbox === null) {
    const folder = await drive.ensureFolder('Inbox', rootId);
    inbox = { folder, processed: await drive.ensureFolder('Processed', folder) };
  }
  saveMemory(stateDir, snapshot());

  // 1. Vault → Drive.
  const plan = planMirror(snapshot(), walkVault(vaultDir, ''));

  for (const dir of missingFolders(plan.upload.map((n) => n.path), folders)) {
    const parentId = folders[parentKey(dir)];
    if (parentId === undefined) throw new Error(`no Drive folder id for ${parentKey(dir)}`);
    folders[dir] = await drive.ensureFolder(lastSegment(dir), parentId);
  }
  saveMemory(stateDir, snapshot());

  // One folder listing per folder for notes the memory does not know (first import, or after
  // a crash): cheaper than a name query per note, and it adopts files a crashed run created.
  const listings = new Map<string, Promise<Map<string, string>>>();
  const childrenOf = (parentId: string): Promise<Map<string, string>> => {
    const known = listings.get(parentId);
    if (known !== undefined) return known;
    const listing = drive.listFolder(parentId).then((files) => {
      const byName = new Map<string, string>();
      for (const file of files) if (!isFolder(file)) byName.set(file.name, file.id);
      return byName;
    });
    listings.set(parentId, listing);
    return listing;
  };

  let uploaded = 0;
  await inPool(plan.upload, 6, async (note) => {
    const parentId = folders[parentKey(note.path)];
    if (parentId === undefined) throw new Error(`no Drive folder id for ${parentKey(note.path)}`);
    const content = readFileSync(join(vaultDir, note.path), 'utf8');
    const name = lastSegment(note.path);
    const known = notes[note.path];
    let id: string;
    if (known !== undefined) {
      await drive.replaceContent(known.id, content);
      id = known.id;
    } else {
      const existing = (await childrenOf(parentId)).get(name);
      if (existing !== undefined) {
        await drive.replaceContent(existing, content);
        id = existing;
      } else {
        id = await drive.createMarkdown(name, parentId, content);
      }
    }
    notes[note.path] = { id, sha1: note.sha1 };
    uploaded += 1;
    if (uploaded % 25 === 0) saveMemory(stateDir, snapshot());
  });
  saveMemory(stateDir, snapshot());

  for (const [path, id] of plan.remove) {
    await drive.trashFile(id);
    delete notes[path];
  }
  saveMemory(stateDir, snapshot());

  // 2. Drive Inbox → vault inbox/ (a collection: tool-written, so exempt from the placement contract).
  const inboxFiles = await drive.listFolder(inbox.folder);
  const inboxDir = join(vaultDir, 'inbox');
  mkdirSync(inboxDir, { recursive: true });
  const taken = new Set<string>([...Object.values(drained), ...readdirSync(inboxDir).map((name) => `inbox/${name}`)]);
  const actions = planInbox(inboxFiles, inbox.processed, drained, taken, today);
  let drainedCount = 0;
  let skippedCount = 0;

  for (const action of actions) {
    switch (action.kind) {
      case 'ignore':
        break;
      case 'skip-folder':
        skippedCount += 1;
        log(`inbox: skipped folder ${action.name}`);
        break;
      case 'skip-unsupported':
        skippedCount += 1;
        log(`inbox: skipped ${action.file.name} (${action.file.mimeType})`);
        break;
      case 'retry-move':
        await drive.moveFile(action.file.id, inbox.folder, inbox.processed);
        break;
      case 'drain-doc':
      case 'drain-text': {
        const text = await readInboxText(drive, action);
        writeFileSync(join(vaultDir, action.path), renderDrainedNote(action.file.name, text, today), { mode: 0o644 });
        drained[action.file.id] = action.path;
        // Persist before the Drive move: if the move fails, the next run finds the id in `drained`,
        // retries the move, and does not write the note into the vault a second time.
        saveMemory(stateDir, snapshot());
        drainedCount += 1;
        await drive.moveFile(action.file.id, inbox.folder, inbox.processed);
        break;
      }
      default:
        return assertNever(action);
    }
  }

  return (
    `mirror: ${plan.upload.length} up, ${plan.remove.length} removed, ${plan.unchanged} unchanged; ` +
    `inbox: ${drainedCount} drained, ${skippedCount} skipped`
  );
};

const fromEnv = (): SyncDeps => {
  const home = homedir();
  return {
    drive: makeDrive({
      clientId: env('NOTES_DRIVE_CLIENT_ID'),
      clientSecret: env('NOTES_DRIVE_CLIENT_SECRET'),
      refreshToken: env('NOTES_DRIVE_REFRESH_TOKEN'),
    }),
    vaultDir: process.env.NOTES_DRIVE_VAULT_DIR ?? join(home, 'dev/notes/remotevault'),
    stateDir: process.env.NOTES_DRIVE_STATE_DIR ?? join(home, '.local/state/notes-drive'),
    today: localDay(new Date()),
  };
};

if (import.meta.main) {
  runSync(fromEnv())
    .then((summary) => log(summary))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[notes-drive] failed: ${message}\n`);
      process.exit(1);
    });
}
