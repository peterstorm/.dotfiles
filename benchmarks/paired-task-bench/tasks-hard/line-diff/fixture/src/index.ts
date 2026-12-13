import { editScript } from './edit-script.ts';
import { formatPatch } from './format.ts';
import { groupHunks } from './hunks.ts';

export { applyPatch } from './apply.ts';
export { PatchError, type PatchErrorKind } from './errors.ts';

// diff: a unified-diff patch that turns `a` into `b` ("" when they are equal).
export function diff(a: readonly string[], b: readonly string[]): string {
  const edits = editScript(a, b);
  if (edits.every((e) => e.kind === 'equal')) return '';
  return formatPatch(groupHunks(edits));
}
