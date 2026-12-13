import type { Edit, Hunk } from './types.ts';

const PREFIX: Record<Edit['kind'], string> = { equal: ' ', delete: '-', insert: '+' };

// range: "start,count" with the unified-diff conventions: ",count" is left out when the
// count is 1; an empty range names the line before it (0 at the start of the file).
const range = (index: number, count: number): string =>
  count === 0 ? `${index},0` : count === 1 ? `${index + 1}` : `${index + 1},${count}`;

export function formatHeader(h: Hunk): string {
  return `@@ -${range(h.oldIndex, h.oldCount)} +${range(h.newIndex, h.newCount)} @@`;
}

export function formatHunk(h: Hunk): string {
  return [formatHeader(h), ...h.edits.map((e) => PREFIX[e.kind] + e.line)].map((l) => `${l}\n`).join('');
}

export function formatPatch(hunks: readonly Hunk[]): string {
  return hunks.map(formatHunk).join('');
}
