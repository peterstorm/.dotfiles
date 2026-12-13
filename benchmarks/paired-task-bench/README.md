# Paired task bench — same agentic tasks, two serving arms

Answers one question per comparison: **on the same small coding tasks, does arm B
pass as often as arm A, and what does a task cost it in wall-clock and generated
tokens?** Built for DeepSeek-V4.1-Flash on ds4-native (MXFP4, exact) against the
TrellisMX 2.35 bpw Flare package (runbook
`scripts/inference/runbooks/ds41-trellismx-flare-runbook-2026-12-13.md`). It works
for any two OpenAI-compatible endpoints that serve tool calls.

Tokens per second hides what an agent pays for. A quantised model that thinks
longer, needs more turns, or breaks more tool calls can be faster per token and
slower per task. This bench measures per task.

```bash
bun install
bun test                       # 81 tests, ~6 s; needs Docker (pulls nothing at test time once the image is local)
bun run typecheck
bun src/cli.ts validate        # every task's check fails the fixture and passes the reference solution
```

`docker pull oven/bun@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d` once
(it is `oven/bun:1.4.4`, the sandbox image, pinned in `src/infra/docker-workspace.ts`).

## Running a comparison

The two DS4.1 arms each need both GPUs, so they run **one after the other**,
each in its own session, into one results file. A pair is (task, repetition).

```bash
# Arm A: ds4-native is the primary on :8000.
bun src/cli.ts run --arm native --model deepseek-v4.1-flash-native --temperature 1 --top-p 1 --reps 3

# switch-ds41-trellismx.sh start, wait for /v1/models, then arm B.
bun src/cli.ts run --arm trellismx --model deepseek-v4.1-flash-trellismx-tp2 --temperature 1 --top-p 1 --reps 3

bun src/cli.ts report --a native --b trellismx --out results/native-vs-trellismx.md
```

Defaults: `--base-url http://192.168.0.80:8000/v1`, `--api-key-file
~/.config/ds4-flash/api-key` (both engines read that key), `--tasks tasks/`,
`--results results/runs.jsonl`. `--only id,id` selects tasks. `--extra-body
'{"…":…}'` adds request fields such as a thinking switch; it is part of the arm's
settings.

- **Resumable and idempotent.** `run` appends one record per finished episode and
  skips every (task, rep) the results file already holds for that arm. An
  interrupted run resumes with the same command. A lock file refuses a second
  concurrent writer. On SIGINT or SIGTERM, `run` removes the open sandbox (its
  container and temp directory) and the lock, then exits 130 or 143; the episode in
  flight is not recorded. A second signal during that cleanup kills it outright, and
  only then can a `ptb-*` container or a stale `.lock` be left behind.
- **One arm, one configuration.** An arm name is bound to its model, temperature,
  top-p and extra body on its first record. Running it again with other settings is
  refused; use a new arm name.
- **Tasks are versioned by content.** Every record carries the sha256 of the task's
  `task.json`, `prompt.md`, `fixture/` and `hidden/`. A pair whose two runs saw
  different versions of a task is refused, and so is resuming an arm after its task
  changed. The reference `solution/` is outside the digest. To fix a task partway
  through an arm, move that task's records out of the results file (keep them aside,
  e.g. in `results/pilot/`) and run again: the other tasks' records are still valid.
- **A prompt must determine every hidden assertion.** The arms differ only in the
  model, so a task may fail a model for not doing what `prompt.md` and the fixture say,
  never for choosing one of two reasonable readings. On 2026-12-13 the first native
  episodes failed `lru-ttl-cache` and `json-pointer` on exactly that, and an audit of
  every assertion against its prompt tightened five prompts (`cart-discounts`,
  `csv-quoted-fields`, `duration-parse`, `json-pointer`, `lru-ttl-cache`). Repeat
  that audit for any new task.
- **A timing bound separates complexity classes, with margin both ways.** Measure the
  reference and a deliberately naive solution in the sandbox image under its limits,
  and put the bound between them. `lru-ttl-cache` first had a 2 s bound that its own
  reference took 1.9–2.0 s to meet, and a native episode failed it by 3.5 ms; it is now
  12 s (reference ~2 s, a scan per call ~76–97 s).
- **An unreachable endpoint is not a model failure.** A refused or dropped connection
  stops the arm with exit code 2 and records nothing for the episode, so a re-run
  attempts it again. An HTTP error or an unparsable reply is recorded as a
  `model-error` ending, and counts as the model's failure. A request counts as
  `time-limit` only when the episode's own deadline ends it. Bun's `fetch` has an idle
  timer that fails a request receiving nothing for 300–360 s, which a non-streaming
  request to a slow model reaches; the adapter turns it off. Before that fix (2026-12-13)
  it cut a native turn at 305 s and recorded the episode as `time-limit` after 864 s.

## Episode

The model gets a fixed system prompt, the task's `prompt.md`, and five tools:
`read_file`, `write_file`, `replace_in_file`, `list_files` and `run` (bash in the
sandbox). Each tool result is clipped to 16,000 characters. The episode ends when:

- the model answers without a tool call (`finished`);
- it reaches the task's `maxSteps` model turns (`step-limit`);
- it reaches `maxCompletionTokens` generated tokens, reasoning included
  (`token-limit`). Each request asks for at most what is left, capped at 65,536;
- it reaches `timeoutSeconds` of wall-clock (`time-limit`). Each request's timeout
  is what is left.

Then the task's `check` runs in the sandbox with `hidden/` copied in at
`__hidden__/`, which the model can neither read nor write through the file tools.
Exit code 0 passes. The check runs after every ending, so a run cut short can still
pass.

The sandbox is a fresh copy of `fixture/`, bind-mounted at `/work` in the pinned
Bun image:

- `--network none`, run as the invoking user;
- 4 GiB memory, 4 CPUs, 512 pids, all capabilities dropped;
- each `run` command limited to 120 s;
- file tools refuse any path through a symbolic link, absolute paths, `..` escapes
  and `__hidden__`.

Every episode's full transcript (assistant content, reasoning and tool calls, plus
the tool results) is written to `results/transcripts/<arm>/<task>-<rep>.json`, next
to the record.

## Report

`report` pairs the two arms and prints Markdown:

| Figure | Meaning |
|---|---|
| Passed (95% Wilson) | Per arm, over the paired runs |
| Only A / only B passed, exact McNemar p | The paired outcome test: the pairs where the arms disagree |
| Hidden tests passed, B minus A, exact sign-flip p | Partial credit: each run's share of its task's hidden tests, read from the check's `bun test` summary in the record. A task's count is the most tests any of its paired runs completed (a hidden file that fails to load counts as one failure). Per arm the mean over tasks; B minus A with a 95% bootstrap interval over tasks and the exact paired permutation (sign-flip) test over tasks. A run whose check left no summary scores 0 and is counted |
| Wall-clock per task, completion tokens per task | B over A, as the geometric mean of the per-task ratios (means over reps), with a 95% bootstrap interval over tasks (4,000 resamples, seeded: `--seed`, default 20261213) |
| …, tasks both arms passed every time | The same ratios, only where the outcome was equal: cost at equal quality |
| Completion tokens per pass | All completion tokens an arm spent, divided by its passes: the price of one success |
| Mean steps, broken tool calls, endings | Where the difference comes from |

**Power.** With 8 tasks × 3 reps there are 24 pairs. McNemar detects a large pass-rate
gap at best (with 6 discordant pairs all one way, p = 0.031). The cost ratios and the
hidden-test share are the sharper instruments: their intervals are over tasks, and a
share moves when a model gets a task mostly right, where pass/fail does not. With 8
tasks the sign-flip test's smallest p-value is 2/256 = 0.008 (every task one way).
Partial credit needs no re-run: it is read from records already written.

## Tasks

| Task | Kind | What the hidden check covers |
|---|---|---|
| `duration-parse` | implement to a written spec | `1h30m`-style parsing, ordering, rounding, 26 malformed inputs |
| `csv-quoted-fields` | fix from a bug report | RFC 4180 quoting, CRLF, line breaks in fields, error line numbers |
| `lru-ttl-cache` | implement a class to a contract | LRU order, `has` without touching recency, TTL edges, eviction callbacks, no full scans |
| `emitter-once-during-emit` | fix two reported bugs | snapshot semantics, `off` during `emit`, re-entrant `once` |
| `semver-satisfies` | implement to a written spec | npm range semantics without prereleases: caret, tilde, hyphen, X-ranges, `\|\|` |
| `interval-set` | fix plus two features | `normalize` against a reference model, `subtract`, `totalLength` |
| `json-pointer` | implement to RFC 6901 | escapes, array index rules, an immutable `set` that shares structure |
| `cart-discounts` | multi-file fix plus feature | integer cents, half-away rounding per line, buy-x-get-y, promotions that do not compound |

### Hard set (`tasks-hard/`)

The set above sits at ds4-native's ceiling (24/24 on 2026-12-13), so it can show
only a gross regression. `tasks-hard/` asks more of a model per task, so that
hidden-test shares spread out and nearly equal models can separate; its design and
rules are in
`tasks-hard/DESIGN.md`. Budgets are 100 steps, 300,000 completion tokens and 90
minutes for both arms: a safety net, not a criterion, since native decodes 3–4×
slower. Run it with `--tasks tasks-hard` into its own results file and arm names.

| Task | Kind | What the hidden check covers |
|---|---|---|
| `ledger-reconcile` | three-defect bug hunt from a finance report | FX rate on its own date, revaluation sign for liabilities, account roll-up by parent links; regressions on reversals, rounding, locks |
| `invoice-quirks` | change legacy code without breaking it | characterisation tests of eight quirks, tiered tax rounded once per group, credit notes as after-minus-before recomputation |
| `job-queue` | async state machine on a fake scheduler | priority and FIFO, backoff, timeouts, cancellation in every state, re-entrant `add`, `onIdle`, no leaked timers |
| `line-diff` | algorithm and format | minimality by property, GNU hunk shape, strict `applyPatch`, 50,000 lines under 1 s (reference ~40 ms, O(n·m) ≥3.5 s) |
| `mini-sql` | evaluator over a given parser | three-valued logic, grouping and aggregate NULL rules, static-check order, ORDER BY keys and NULL placement, OFFSET/LIMIT |
| `build-graph` | graph algorithms | error precedence, canonical cycle, smallest-ready topological order, early cutoff; 200,000-deep chains without recursion |
| `rrule-expand` | spec-heavy dates | RRULE subset in IANA zones, DST gaps and overlaps (incl. Lord Howe, Apia 2011), dedupe before COUNT; expectations checked against an independent brute force |
| `tiny-interp` | language semantics | closures over variables, bigint and float rules, evaluation order, five error kinds, tail calls 1,000,000 deep |

Every hidden assertion was audited against its prompt and fixture by a reviewer that
did not write the task. Two wording gaps were closed.

A task is a directory `tasks/<id>/` (or `tasks-hard/<id>/`):

- `task.json`: id, title, budgets, and the check argv;
- `prompt.md`;
- `fixture/`: what the model starts from;
- `hidden/`: the check's tests;
- `solution/`: a reference laid over the fixture by `validate`.

`validate` proves each check discriminates: the untouched fixture fails, and the
fixture with the solution laid over it passes. Run it after editing a task.

**What the check trusts.** It runs in the sandbox the model changed. A model could in
principle game it, for example with a `bunfig.toml` preload, and both arms have the
same opportunity. The transcripts show it if it happens.

## Layout

| Path | Role |
|---|---|
| `src/domain/` | Pure core: task, run record and settings schemas (`model.ts`), path and tool-call parsing, episode arithmetic and budgets (`episode.ts`), the ports (`port.ts`), resumable planning (`plan.ts`), pairing and comparison (`compare.ts`), statistics (`stats.ts`), the report |
| `src/orchestrator/` | The episode loop, the arm loop, task validation, sequencing ports and pure decisions |
| `src/infra/` | The only I/O: the OpenAI-compatible chat adapter, the Docker sandbox, the task store and digest, the results file and its lock |
| `src/cli.ts` | Argument parsing and wiring |

`Result` is shared with the other benchmarks from `benchmarks/shared/result.ts`.
`results/` is git-ignored: transcripts hold whatever the model wrote.
