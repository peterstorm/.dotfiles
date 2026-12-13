`src/intervals.ts` manages sets of half-open integer intervals `[start, end)` (start included, end excluded). An interval with `start >= end` is empty.

1. Bug: `normalize` is supposed to return the canonical form of a list of intervals: sorted by start, with empty intervals dropped and overlapping **or touching** intervals merged (`[1,3)` and `[3,5)` become `[1,5)`). It gets unsorted input and nested intervals wrong. Fix it.
2. Feature: add `subtract(a, b)`, exported from the same module: the canonical form of everything covered by `a` and not by `b` (both are arbitrary lists, not necessarily canonical).
3. Feature: add `totalLength(intervals)`: the number of integers covered by the union (overlaps count once).

`union` and `intersect` already exist and must keep working (they rely on `normalize`). Inputs must not be mutated. Run the tests with `bun test`.
