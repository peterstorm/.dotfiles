import type { Edit, Hunk } from './types.ts';

const PREFIX: Record<Edit['kind'], string> = { equal: ' ', delete: '-', insert: '+' };

export function formatHeader(h: Hunk): string {
  return `@@ -${h.oldIndex + 1},${h.oldCount} +${h.newIndex + 1},${h.newCount} @@`;
}

export function formatHunk(h: Hunk): string {
  return [formatHeader(h), ...h.edits.map((e) => PREFIX[e.kind] + e.line)].join('\n');
}

export function formatPatch(hunks: readonly Hunk[]): string {
  return hunks.map(formatHunk).join('\n');
}
