// The results file: one RunRecord per JSONL line, appended as each episode ends, so an
// interrupted run keeps every finished episode. A lock file beside it refuses a second
// concurrent writer (two writers would run the same pending episodes twice).
import { appendFile, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { err, ok, type Result } from '../../../shared/result.ts';
import { parseRunRecords, type RecordError, type RunRecord } from '../domain/model.ts';

export const readRecords = async (path: string): Promise<Result<readonly RunRecord[], RecordError>> => {
  const text = await readFile(path, 'utf8').catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return '';
    throw e;
  });
  return parseRunRecords(text);
};

export const appendRecord = async (path: string, record: RunRecord): Promise<void> => {
  await appendFile(path, `${JSON.stringify(record)}\n`, 'utf8');
};

export type LockError = { kind: 'locked'; lockPath: string; holder: string };

// lockResults: an exclusive lock on PATH's writer, or who holds it. Release it with the
// returned function; a stale lock (its process gone) is reported, never broken silently.
export const lockResults = async (path: string): Promise<Result<() => Promise<void>, LockError>> => {
  const lockPath = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  try {
    const handle = await open(lockPath, 'wx');
    await handle.writeFile(`${process.pid}\n`);
    await handle.close();
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'EEXIST') {
      const holder = (await readFile(lockPath, 'utf8').catch(() => '?')).trim();
      return err({ kind: 'locked', lockPath, holder });
    }
    throw e;
  }
  return ok(() => rm(lockPath, { force: true }));
};
