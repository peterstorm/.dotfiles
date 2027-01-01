#!/usr/bin/env bun
// ─── notes-drive: vault → Google Drive mirror, Drive Inbox → vault ──────────────
//
// Runs on a homelab systemd user timer. Reads the OAuth grant from the sops template's
// environment file (NOTES_DRIVE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN) and prints one
// summary line per run. The vault is the source of truth: Drive holds a mirror for Gemini
// (NotesSync/) and an Inbox (NotesSync/Inbox/) Gemini writes into; drained Inbox Docs land
// in the vault's inbox/ collection.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
  type MirroredNote,
  type VaultNote,
} from './core.ts';
import { makeDrive, type Drive, type DriveFile } from './drive.ts';

const log = (line: string): void => {
  process.stdout.write(`[notes-drive] ${line}\n`);
};

const env = (name: string): string => {
  const value = process.env[name]?.trim();
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const home = homedir();
const vaultDir = process.env.NOTES_DRIVE_VAULT_DIR ?? join(home, 'dev/notes/remotevault');
const stateDir = process.env.NOTES_DRIVE_STATE_DIR ?? join(home, '.local/state/notes-drive');
const memoryPath = join(stateDir, 'state.json');

/** A missing file is a first run; a malformed one is an error — guessing would re-upload and forget drained ids. */
const readMemory = (): MirrorMemory => {
  if (!existsSync(memoryPath)) return emptyMemory;
  const raw: unknown = JSON.parse(readFileSync(memoryPath, 'utf8'));
  const parsed = parseMemory(raw);
  if (parsed === null) throw new Error(`${memoryPath} is not a notes-drive memory file; refusing to guess`);
  return parsed;
};

const saveMemory = (memory: MirrorMemory): void => {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const temporary = `${memoryPath}.tmp`;
  writeFileSync(temporary, JSON.stringify(memory, null, 2), { mode: 0o600 });
  renameSync(temporary, memoryPath);
};

/** Every mirrorable vault note, hashed. Never descends into hidden folders or inbox/. */
const walkVault = (dir: string, prefix: string, out: VaultNote[]): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (rel !== 'inbox') walkVault(full, rel, out);
    } else if (entry.isFile() && isMirrored(rel)) {
      const content = readFileSync(full);
      out.push({ path: rel, sha1: createHash('sha1').update(content).digest('hex'), bytes: content.length });
    }
  }
};

/** Run [work] over [items], [size] at a time, in order. */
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

/** The text of an Inbox file, or null for something this sync does not read. */
const inboxText = async (drive: Drive, file: DriveFile): Promise<string | null> => {
  if (drive.isDoc(file)) return drive.exportDoc(file.id);
  if (file.mimeType.startsWith('text/') || /\.(md|markdown|txt)$/i.test(file.name)) {
    return drive.downloadText(file.id);
  }
  return null;
};

const sync = async (): Promise<void> => {
  const memory = readMemory();
  const drive = makeDrive({
    clientId: env('NOTES_DRIVE_CLIENT_ID'),
    clientSecret: env('NOTES_DRIVE_CLIENT_SECRET'),
    refreshToken: env('NOTES_DRIVE_REFRESH_TOKEN'),
  });

  const folders: Record<string, string> = { ...memory.folders };
  const notes: Record<string, MirroredNote> = { ...memory.notes };
  const drained: Record<string, string> = { ...memory.drained };
  let inbox = memory.inbox;
  const snapshot = (): MirrorMemory => ({ folders, notes, drained, inbox });

  const rootId = folders[''] ?? (await drive.ensureFolder('NotesSync', 'root'));
  folders[''] = rootId;
  if (inbox === null) {
    const folder = await drive.ensureFolder('Inbox', rootId);
    inbox = { folder, processed: await drive.ensureFolder('Processed', folder) };
  }
  saveMemory(snapshot());

  // 1. Vault → Drive.
  const vaultNotes: VaultNote[] = [];
  walkVault(vaultDir, '', vaultNotes);
  const plan = planMirror(snapshot(), vaultNotes);

  for (const dir of missingFolders(plan.upload.map((n) => n.path), folders)) {
    const parentId = folders[parentKey(dir)];
    if (parentId === undefined) throw new Error(`no Drive folder id for ${parentKey(dir)}`);
    folders[dir] = await drive.ensureFolder(lastSegment(dir), parentId);
  }
  saveMemory(snapshot());

  // One folder listing per folder for notes the memory does not know (first import, or after
  // a crash): cheaper than a name query per note, and it adopts files a crashed run created.
  const listings = new Map<string, Promise<Map<string, string>>>();
  const childrenOf = (parentId: string): Promise<Map<string, string>> => {
    const known = listings.get(parentId);
    if (known !== undefined) return known;
    const listing = drive.listFolder(parentId).then((files) => {
      const byName = new Map<string, string>();
      for (const file of files) if (!drive.isFolder(file)) byName.set(file.name, file.id);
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
    if (uploaded % 25 === 0) saveMemory(snapshot());
  });
  saveMemory(snapshot());

  for (const [path, id] of plan.remove) {
    await drive.trashFile(id);
    delete notes[path];
  }
  saveMemory(snapshot());

  // 2. Drive Inbox → vault inbox/ (a collection: tool-written, so exempt from the placement contract).
  const inboxFiles = (await drive.listFolder(inbox.folder)).filter((file) => !drive.isFolder(file));
  const inboxDir = join(vaultDir, 'inbox');
  mkdirSync(inboxDir, { recursive: true });
  const taken = new Set<string>([...Object.values(drained), ...readdirSync(inboxDir).map((name) => `inbox/${name}`)]);
  const day = new Date().toISOString().slice(0, 10);
  let drainedCount = 0;
  let skippedCount = 0;

  for (const file of inboxFiles) {
    if (drained[file.id] !== undefined) {
      await drive.moveFile(file.id, inbox.folder, inbox.processed);
      continue;
    }
    const text = await inboxText(drive, file);
    if (text === null) {
      skippedCount += 1;
      log(`inbox: skipped ${file.name} (${file.mimeType})`);
      continue;
    }
    const path = uniquePath(inboxNotePath(file.name, day), taken);
    taken.add(path);
    writeFileSync(join(vaultDir, path), renderDrainedNote(file.name, text, day), { mode: 0o644 });
    drained[file.id] = path;
    drainedCount += 1;
    await drive.moveFile(file.id, inbox.folder, inbox.processed);
    saveMemory(snapshot());
  }

  log(
    `mirror: ${plan.upload.length} up, ${plan.remove.length} removed, ${plan.unchanged} unchanged; ` +
      `inbox: ${drainedCount} drained, ${skippedCount} skipped`,
  );
};

sync().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[notes-drive] failed: ${message}\n`);
  process.exit(1);
});
