import { PatchError } from './errors.ts';

const HEADER = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/;

// applyPatch: applies a unified-diff patch (see format.ts) to `a`.
export function applyPatch(a: readonly string[], patch: string): string[] {
  const out = [...a];
  const lines = patch.split('\n');
  let offset = 0;
  let k = 0;
  while (k < lines.length) {
    const header = HEADER.exec(lines[k]!);
    if (header === null) {
      if (lines[k] === '') {
        k++;
        continue;
      }
      throw new PatchError('malformed', null, `line ${k + 1}: expected a hunk header`);
    }
    let at = Number(header[1]) - 1 + offset;
    k++;
    while (k < lines.length && !lines[k]!.startsWith('@@')) {
      const line = lines[k]!;
      const text = line.slice(1);
      if (line.startsWith(' ')) {
        at++;
      } else if (line.startsWith('-')) {
        out.splice(at, 1);
        offset--;
      } else if (line.startsWith('+')) {
        out.splice(at, 0, text);
        at++;
        offset++;
      }
      k++;
    }
  }
  return out;
}
