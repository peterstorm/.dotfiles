import { PatchError } from './errors.ts';

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/;

type Body = { readonly tag: ' ' | '-' | '+'; readonly text: string };

type ParsedHunk = {
  readonly oldIndex: number;
  readonly oldCount: number;
  readonly newIndex: number;
  readonly newCount: number;
  readonly body: readonly Body[];
};

const malformed = (message: string): PatchError => new PatchError('malformed', null, message);

// index: the 0-based index a header range starts at (an empty range names the line before it).
const index = (start: number, count: number, what: string, line: number): number => {
  if (count > 0 && start === 0) throw malformed(`patch line ${line}: ${what} range starts at line 0`);
  return count === 0 ? start : start - 1;
};

// parse: the hunks of PATCH, or a 'malformed' PatchError. Needs nothing but the text.
function parse(patch: string): ParsedHunk[] {
  if (patch === '') return [];
  const lines = patch.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const hunks: ParsedHunk[] = [];
  let shift = 0; // lines added minus lines removed by the hunks so far
  let oldEnd = 0; // the index just after the previous hunk's old range
  let k = 0;
  while (k < lines.length) {
    const m = HEADER.exec(lines[k]!);
    if (m === null) throw malformed(`patch line ${k + 1}: expected a hunk header`);
    const headerLine = k + 1;
    const oldCount = m[2] === undefined ? 1 : Number(m[2]);
    const newCount = m[4] === undefined ? 1 : Number(m[4]);
    const oldIndex = index(Number(m[1]), oldCount, 'old', headerLine);
    const newIndex = index(Number(m[3]), newCount, 'new', headerLine);
    if (oldIndex < oldEnd) throw malformed(`patch line ${headerLine}: hunk overlaps or precedes the previous one`);
    if (newIndex !== oldIndex + shift) throw malformed(`patch line ${headerLine}: new start does not follow from the old start`);
    k++;

    const body: Body[] = [];
    let olds = 0;
    let news = 0;
    while (olds < oldCount || news < newCount) {
      if (k >= lines.length) throw malformed(`hunk at patch line ${headerLine}: body shorter than its header says`);
      const line = lines[k]!;
      const tag = line[0];
      if (tag !== ' ' && tag !== '-' && tag !== '+') throw malformed(`patch line ${k + 1}: not a context, removed or added line`);
      if (tag !== '+') olds++;
      if (tag !== '-') news++;
      if (olds > oldCount || news > newCount) throw malformed(`hunk at patch line ${headerLine}: body longer than its header says`);
      body.push({ tag, text: line.slice(1) });
      k++;
    }
    if (body.every((x) => x.tag === ' ')) throw malformed(`hunk at patch line ${headerLine}: changes nothing`);
    hunks.push({ oldIndex, oldCount, newIndex, newCount, body });
    shift += newCount - oldCount;
    oldEnd = oldIndex + oldCount;
  }
  return hunks;
}

// applyPatch: applies a unified-diff patch to `a` exactly where its headers say (no fuzz,
// no search). The whole patch is parsed before any hunk is applied, so a malformed patch
// is reported as such even when an earlier hunk would not fit. `a` is not modified.
export function applyPatch(a: readonly string[], patch: string): string[] {
  const hunks = parse(patch);
  const out: string[] = [];
  let at = 0;
  hunks.forEach((h, n) => {
    if (h.oldIndex + h.oldCount > a.length) throw new PatchError('mismatch', n, `hunk ${n} runs past the end of the input`);
    for (; at < h.oldIndex; at++) out.push(a[at]!);
    for (const { tag, text } of h.body) {
      if (tag !== '+') {
        if (a[at] !== text) throw new PatchError('mismatch', n, `hunk ${n}: line ${at + 1} differs from the patch`);
        at++;
      }
      if (tag !== '-') out.push(text);
    }
  });
  for (; at < a.length; at++) out.push(a[at]!);
  return out;
}
