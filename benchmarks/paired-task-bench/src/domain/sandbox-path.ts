// A path the model names, parsed into one that stays inside the episode's sandbox.
// Pure: the shell still resolves symbolic links before it touches the file.
import { posix } from 'node:path';
import { err, ok, type Result } from '../../../shared/result.ts';

export type SandboxPath = string & { readonly __brand: 'SandboxPath' };

export type PathError = { kind: 'bad-path'; path: string; reason: 'empty' | 'absolute' | 'escapes' | 'nul' | 'hidden-tests' };

// The directory the check copies hidden/ into; the model may not read or write it.
export const HIDDEN_DIR = '__hidden__';

export const parseSandboxPath = (raw: string): Result<SandboxPath, PathError> => {
  if (raw.includes('\0')) return err({ kind: 'bad-path', path: raw, reason: 'nul' });
  const trimmed = raw.trim();
  if (trimmed === '') return err({ kind: 'bad-path', path: raw, reason: 'empty' });
  if (posix.isAbsolute(trimmed)) return err({ kind: 'bad-path', path: raw, reason: 'absolute' });
  const normalized = posix.normalize(trimmed).replace(/\/+$/, '') || '.';
  if (normalized === '..' || normalized.startsWith('../')) return err({ kind: 'bad-path', path: raw, reason: 'escapes' });
  if (normalized === HIDDEN_DIR || normalized.startsWith(`${HIDDEN_DIR}/`)) {
    return err({ kind: 'bad-path', path: raw, reason: 'hidden-tests' });
  }
  return ok(normalized as SandboxPath);
};
