`src/` holds a line-based diff tool: `diff(a, b)` writes a unified-diff patch and `applyPatch(a, patch)` applies one. It has several defects. Make it meet the specification below.

The public API is what `src/index.ts` exports: `diff`, `applyPatch` and `PatchError` (see `src/errors.ts`). The hidden tests use only these, so you may restructure the other modules freely.

A *line* is a string without `"\n"`. It may be empty and may contain anything else, including a leading space, `+`, `-`, `@` or `\`. Inputs are arrays of lines. Neither function may modify its input arrays (many tests pass frozen arrays).

## Patch format

A patch is `""` or a sequence of hunks, and nothing else: no `---`/`+++` file headers, no `\ No newline at end of file` markers. Every line of a patch, the last one included, ends with `"\n"`.

A hunk is a header line followed by its body.

- **Header:** exactly `@@ -<oldStart>,<oldCount> +<newStart>,<newCount> @@`, with single spaces and nothing before or after it. A `,<count>` is left out when that count is 1 (`@@ -3 +3,2 @@`). A start is the 1-based number of the range's first line; when the count is 0, the start is instead the number of the line *before* the empty range, 0 at the start of the file. Examples: `@@ -0,0 +1,2 @@` adds two lines to an empty file; `@@ -5,0 +6,2 @@` inserts two lines after line 5; `@@ -6 +5,0 @@` deletes line 6 (nothing takes its place: the new range is empty, after new line 5).
- **Body:** one line per line of the hunk: a space then the text for a context line (a line present in both files), `-` then the text for a line of `a` that is removed, `+` then the text for a line of `b` that is added. The old range is the context and `-` lines; the new range is the context and `+` lines; the header's counts are those two numbers.

## `diff(a, b): string`

Returns a patch that turns `a` into `b`.

1. **Minimal.** The number of `-` lines plus the number of `+` lines equals `a.length + b.length - 2·L`, where `L` is the length of a longest common subsequence of `a` and `b`. When several minimal edit scripts exist, any of them is accepted: the tests check the properties in this section, and compare whole patch texts only where these rules leave a single possible output.
2. **Hunks.** Each hunk has 3 context lines before its first change and 3 after its last change, fewer only where the file begins or ends first. Two changes separated by at most 6 unchanged lines belong to the same hunk, with every line between them shown as context; changes separated by 7 or more unchanged lines belong to different hunks. So a hunk never has more than 6 context lines in a row, and consecutive hunks always leave at least one line of `a` out between them.
3. **Order.** Hunks are in file order, and so are the lines inside a hunk. Within each run of changes (between two context lines, or between a context line and the start or end of the hunk) all `-` lines come before all `+` lines.
4. If `a` and `b` are equal, the patch is `""`.

Example: `a` is `"l1"` … `"l20"`, and `b` is the same with `"l10"` replaced by `"X"`. `diff(a, b)` returns this text (each line ending in `"\n"`):

```
@@ -7,7 +7,7 @@
 l7
 l8
 l9
-l10
+X
 l11
 l12
 l13
```

## `applyPatch(a, patch): string[]`

Applies any patch in this format, not only one `diff` made: a hunk may have any number of context lines (0 included), its `-` and `+` lines may come in any order, and a header may also write a count of 1 explicitly (`@@ -3,1 +3,1 @@` is read like `@@ -3 +3 @@`). It returns a new array (also for the patch `""`), or throws a `PatchError`.

The patch is split into lines at each `"\n"` (the empty string after the final `"\n"` is not a line). First the **whole** patch is parsed, from its text alone. It is **malformed** (`kind: 'malformed'`, `hunk: null`) when:

- a line is not where the format puts it: anything before the first header or after a hunk's body other than the next header (an empty line included), a header that does not match the format exactly, or a body line that does not start with a space, `-` or `+`. A body is read line by line until both of the header's counts are reached;
- a body ends (at the end of the patch) before both counts are reached, or a body line would take a count past the header's value;
- a count is greater than 0 but its start is 0;
- a hunk has no `-` or `+` line;
- a hunk's old range starts before the previous hunk's old range ends (hunks out of order or overlapping; a hunk may start right where the previous one ends);
- a hunk's new range does not start where the earlier hunks put it: comparing 0-based start indexes (`start - 1` for a non-empty range, `start` for an empty one), the new index must equal the old index plus the lines all earlier hunks add minus the lines they remove.

A malformed patch is reported as malformed even when one of its hunks would also not fit `a`.

Then the hunks are applied in order, each exactly where its header says: no searching for another position, no fuzz. The lines of `a` outside the hunks are kept. A hunk **mismatches** (`kind: 'mismatch'`, `hunk`: its 0-based index in the patch) when its old range does not lie within `a` (an empty range lies within `a` when its 0-based index is at most `a.length`), or when one of its context or `-` lines differs from the line of `a` at that position. The error names the first hunk that mismatches.

## Speed

`diff` of two 50,000-line arrays that differ by fewer than 100 deleted plus inserted lines (changes at the first and last lines among them) must return within 1 second in the test sandbox (4 CPUs, 4 GiB of memory). Anything that does work proportional to `a.length × b.length` takes several seconds there, and an (n+1)×(m+1) table does not fit in memory; an O((n+m)·D) algorithm such as Myers', where D is the number of deleted plus inserted lines, takes about 40 ms.

Run the existing tests with `bun test`, and add your own.
