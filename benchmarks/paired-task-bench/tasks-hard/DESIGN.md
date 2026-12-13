# Hard task set: design

The first set (`../tasks/`) sits at native ds4-native's ceiling: 24/24 on 2026-12-13, so
the bench could only show TrellisMX being grossly worse. This set first aimed at
**native passing about half the time**, where two models of nearly equal quality can
separate on pass/fail. The native pilot on 2026-12-13 passed the first six tasks it
finished, at 7–27 minutes and 40–160k tokens each, so harder still would make an arm
take most of a day. Quality is instead measured by **partial credit** (the share of
hidden tests passed, with a paired sign-flip test over tasks; see the bench README's
report section), which separates close models without a task near 50%: these tasks'
36–124 hidden tests give the share room to move. A task is reworked only if native
fails it outright or its tests are all-or-nothing.

It is a separate directory so the first set stays a stable baseline:

```
bun src/cli.ts validate --tasks tasks-hard
bun src/cli.ts run --tasks tasks-hard --results results/hard.jsonl --arm native-hard …
```

## What makes a task hard here (and what must not)

Hard means **depth of reasoning over a well-determined spec**, never guessing:

- **Size and locality.** 400–1,500 lines of fixture across several files. The model has
  to read before it edits, and the cause of a symptom sits away from where it shows.
- **Interacting rules.** Many rules that each look simple and constrain each other
  (ordering, rounding, null semantics, retries and cancellation).
- **Several defects or requirements at once.** Fixing the obvious one is not enough;
  the hidden tests cover each.
- **Algorithmic or performance demands** that a naive approach fails, with any timing
  bound placed between a measured reference and a measured naive solution (see the
  bench README: a bound separates complexity classes, with margin both ways).
- **Preserving existing behaviour** the code determines exactly, while changing it.

Hard must **not** come from:

- a prompt that leaves an asserted value open (every hidden assertion must follow from
  `prompt.md` plus the fixture's code, comments and visible tests; the bench README's
  rule, enforced by an audit of every assertion);
- exact formatting nobody specified, non-unique "correct" outputs asserted as one
  string, or tests coupled to an implementation choice the prompt does not fix;
- timing bounds near the reference, randomness, wall-clock time, the network, or
  anything outside the pinned `oven/bun` image (no npm dependencies; `bun:test` only).

## Budgets

`task.json` applies to both arms alike: `maxSteps` 100, `maxCompletionTokens` 300,000,
`timeoutSeconds` 5,400. The time limit is a safety net, not a criterion: native decodes
at ~3–4× less speed than TrellisMX, so a tight one would fail native for speed and
confound the quality comparison. Native's longest episode in the first set was 11 min.

## The tasks

| id | kind | what makes it hard |
|---|---|---|
| `ledger-reconcile` | multi-file bug hunt | A double-entry ledger (accounts, journal, FX revaluation, reversals, reports; ~700 lines). A user report gives concrete wrong numbers. Three independent defects in three files produce them; the report's symptom points at the report module, the causes are elsewhere. |
| `job-queue` | async state machine | Implement a job queue against an injected scheduler: concurrency limit, priorities with FIFO ties, retries with exponential backoff, cancellation by `AbortSignal` (queued and running), `onIdle()`. Tests drive a fake scheduler, so every ordering is determined. |
| `line-diff` | algorithm + format | Implement a line diff and patch: minimal edit scripts, unified-diff hunks with 3 lines of context and merging, `applyPatch` that rejects mismatches. Tested by properties (round trip, minimality, hunk shape) rather than one expected text, plus a 20,000-line input that rules out an O(n·m) table. |
| `mini-sql` | evaluator over a given parser | A tokenizer, parser and AST exist (~600 lines). Implement the evaluator: WHERE with three-valued NULL logic, GROUP BY with aggregates and their NULL rules, HAVING, ORDER BY with NULL placement and stable ties, LIMIT/OFFSET. Every semantic is spelled out in the prompt. |
| `build-graph` | graph algorithms | An incremental build planner: rebuild set from changed inputs with early cutoff (a target whose output hash is unchanged does not dirty its dependants), deterministic topological order, cycle detection reporting the cycle in a canonical rotation. |
| `invoice-quirks` | change without breaking | A 500-line legacy invoice calculator with deliberate quirks the code fixes exactly. Add tiered tax and credit notes. Hidden tests include characterisation tests of the old behaviour, so a "cleanup" that changes a quirk fails. |
| `rrule-expand` | spec-heavy domain | Expand an iCalendar RRULE subset (FREQ DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY incl. ordinal, BYMONTHDAY incl. negative, COUNT, UNTIL, WKST) in an IANA time zone, with the DST rules stated: a nonexistent local time moves forward by the gap, an ambiguous one takes the earlier offset. |
| `tiny-interp` | language semantics | An interpreter for a small given language (parser provided): lexical scope, closures capturing variables not values, recursion, and tail calls that must run 1,000,000 deep without a stack overflow. |

## Per-task deliverables

Same layout as `../tasks/`: `task.json`, `prompt.md`, `fixture/` (with `package.json`
and any visible tests), `hidden/*.hidden.test.ts` (imports `../src/…`), `solution/`
(laid over the fixture). Then:

1. `bun src/cli.ts validate --tasks tasks-hard --only <id>`: the fixture fails, the
   solution passes.
2. The assertion audit: each hidden assertion traced to the prompt or fixture text that
   determines it.
3. Any timing bound measured in the sandbox image under its limits (reference and naive).
4. Calibration: a pilot on native; a task native never makes progress on, or whose
   hidden tests pass all together or not at all, is reworked or dropped.
