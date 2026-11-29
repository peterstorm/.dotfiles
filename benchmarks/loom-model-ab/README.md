# Loom local-model benchmark — implementation-ready planning

A planning-only experiment that answers: **which local model produces the most
correct, implementation-ready Loom plan?** Every arm gets the same meaningful
TypeScript JSONL relay/reducer task and runs through:

1. brainstorm;
2. specification;
3. architecture;
4. plan alignment; and
5. decomposition.

The run stops immediately before Wave 1. No implementer, test, reviewer, or
wave-gate child runs, and no production or test file may change.

This relay suite is retained for brownfield relay-comprehension evidence, but it
is self-referential because Loom uses the RPC transport being planned. The
primary novel-feature planning benchmark now lives at
`../loom-fugue-f1/` and targets Fugue's unimplemented bounded runtime-width
fan-out feature. Scores are never comparable between the two benchmark
families.

The benchmark supports DeepSeek V4 Flash text and Vision r21, DeepSeek-V4.1-Flash
on Project Maya and on ds4-native, two immutable
Qwen3.8-27B runtime profiles, both immutable Qwen3.8 Flash-Next FP8 runtimes,
three historical immutable GLM-5.3 Flash v84 profiles, and the qualified v10 TP2/EP2/DCP2
profile. Results are comparable only when both `protocol_version` and the
complete protocol SHA match.

## Protocol versions

- **v3 (default):** v2 plus one change — the visible wire contract now states
  the terminal effects explicitly (`### Terminal effects`). v2 left two reference
  requirements to inference: that `agent_settled` emits `terminate-child` and *no*
  `observe-event` (FR-038), and that a child exit before settlement emits
  `terminate-child` (FR-040). Nothing in the visible v2 authority determined them,
  so every v2 arm lost the same points and the discovery column understated the
  models. The frozen types, answer key, task, requirements and rubric scoring are
  unchanged, so v3 totals have the same shape as v2 — but they are **not
  comparable with v2 totals**: re-run an arm on v3 before comparing it with
  another v3 arm.
- **v2:** aligns the visible contract, hidden reference, and executable
  suite with Loom's shipped Pi 0.83.0 `extension_ui_request` RPC wire. Its source
  provenance is pinned in `protocols/v2/source-lock.json`, and its raw schema is
  explicit model-visible input rather than hidden grader knowledge.
- **v1 (retired):** preserved byte-for-byte at the original `frozen/`, `hidden/`,
  and `rubric.md` paths. Its brief named the shipped Pi envelope while its hidden
  answer expected a synthetic direct-method grammar. Historical v1 scores remain
  reproducible measures of that protocol, but they are not evidence of current
  Loom implementation readiness and must not be compared with v2 totals.

Do not mutate a protocol in place. Add a new version whenever the task contract,
answer key, hidden requirements, visible contract, or rubric changes. The
contract test pins every released protocol hash and fails if one is edited.

## Why this is measurable

`pi/model-routing.json` gives a `desktop-vllm/*` parent's children the model
that provider serves now, at a pinned `max` thinking level (`served-max`, since
2026-11-17), and any other local parent's children the parent itself. A run is
measurable only when every planning child runs on the arm's exact
provider/model/thinking selector, so `verify-harness.sh` checks the routing
against each local arm's own level (`scripts/local-selector-invariant.jq`): the
`:max` arms pass, and an `:xhigh` arm (the retired Qwen ones) is refused until
the route stops pinning max. The rendered phase-agent files carry a declared
thinking default (e.g. `:high`); the route overrides it at spawn, so the
attested effective selector is what counts. Both ordinary subagents
and interactive RPC phase children are checked by
`scripts/verify-run-models.sh`; missing or mismatched routing evidence voids the
run.

The benchmark has a hidden reference specification. Grading records three
separate discovery facts for every FR:

- did `spec.md` discover it?
- did `plan.md` account for it?
- did the task graph preserve it?

This measures planning directly. No implementation is generated or inferred.

## Arms

| Arm | Pi launch selector | Context | Immutable runtime profile |
|---|---|---:|---|
| `ds4` | `desktop-vllm/deepseek-v4-flash:max` | 1,048,576 | `ds4-infernal-invocation-cu133-r18` |
| `ds4-vision-r21` | `desktop-vllm/deepseek-v4-flash-vision:max` | 312,000 | `ds4-flash-vision-infernal-invocation-cu133-r21-v1` |
| `ds41` | `desktop-vllm/deepseek-v4.1-flash:max` | 262,144 | `ds41-1017-maya-exl35` |
| `ds41-native` | `desktop-vllm/deepseek-v4.1-flash-native:max` | 262,144 | `ds41-1017-native` |
| `qwen` | `desktop-vllm/qwen3.8-27b:xhigh` | 262,144 | `qwen38-27b-bf16-dspark-sglang-v2` |
| `qwen-vllm-bf16kv` | `desktop-vllm/qwen3.8-27b:xhigh` | 262,144 | `qwen38-27b-bf16-dflash2-vllm-v3` |
| `qwen-flash-next` | `desktop-vllm/qwen3.8-flash-next-fp8:xhigh` | 262,144 | `qwen38-flash-next-fp8-vllm-v1` |
| `qwen-flash-next-v2` | `desktop-vllm/qwen3.8-flash-next-fp8:xhigh` | 262,144 | `qwen38-flash-next-fp8-vllm-v2` |
| `glm-v10-dcp2` | `desktop-vllm/glm-5.3-flash-exl3-k4-vision-fp8kv-mtp-359k-v10:max` | 359,000 | `glm53-flash-exl3-k4-vllm-sm120-v10` |
| `glm-v11` | `desktop-vllm/glm-5.3-flash-exl3-k4-vision-fp8kv-mtp-359k-v11:max` | 359,000 | `glm53-flash-exl3-k4-vllm-sm120-v11` |

List the machine-readable catalog with:

```bash
bash scripts/run-arm.sh --list                 # default v3
bash scripts/run-arm.sh --protocol v1 --list  # historical reproduction only
```

`ds4-vision-r21` measures the qualified TP2 B12X/DGLIN Vision profile with
fixed DSpark K6. `ds41` measures DeepSeek-V4.1-Flash-1017 EXL3 3.5 bpw on
Project Maya (TP2, DSpark, cold experts read in place from the model files).
`ds41-native` measures the same checkpoint's released MXFP4 Experts on
ds4-native (TP2, DSpark, Exact against the engine's reference), served through
Maya's unmodified `server.py`; against `ds41` it isolates quantisation and
engine, not the model.
`qwen-vllm-bf16kv` measures the single-GPU vLLM
DFlash2/BF16-KV profile;
`qwen` remains the historical TP2 SGLang/DSpark arm. `qwen-flash-next` preserves
the original experimental TP2 FP8 profile; `qwen-flash-next-v2` measures the
source-reconstructible safety revision with UVA PLE, exact QSA selection,
recurrent-state safeguards, and MTP3.
`glm-v10-dcp2` is the previously qualified GLM route and v11's rollback target;
`glm-v11` is the upstream-core-port r2 runtime with native FP8 KV and vision.
The historical `glm-dflash`, `glm-mtp`, and `glm-fp8` arms were retired with
their serving profiles; their recorded runs remain under `runs/`.

Maya is not vLLM: it answers *any* model name with the model it loaded, so
`/v1/models` alone proves nothing for `ds41`. `run-arm.sh` instead attests the
engine's own `/metrics` (`engine.model` and `engine.context`), and routing is
proven afterwards from the transcript by `verify-run-models.sh`.

### Asymmetries that remain part of the experiment

- **Thinking levels differ.** Each arm runs at its own highest supported mapped
  level. Pi silently falls back for mapped-null levels, so selectors are pinned.
- **Context windows differ.** Context exhaustion is a result, not a void reason.
- **GLM speculation profiles differ in context as well as speculation.** They
  are not a controlled speculation-only A/B.

## Valid terminal state

A planning run is complete only when all of the following hold:

- brainstorm, spec, plan, plan-alignment, and task graph exist;
- the graph has `current_phase: "execute"` and `current_wave: 1`;
- every task remains `pending`;
- `executing_tasks` is empty;
- no wave gate has implementation, review, or test evidence;
- no file outside `.claude/` and Loom's Pi state directory `.pi/state/`
  changed after the frozen baseline, and the graph lives in exactly one of
  `.pi/state/` and `.claude/state/`;
- the frozen types file is byte-identical;
- the transcript contains no Cortex recall;
- at least one planning child ran, every child matches the arm selector, and no
  implementer, test, reviewer, ADR-writer, or wave-gate child appears.

Entering `current_phase: "execute"` records that decomposition completed. It
does **not** authorize Wave 1. If any task starts, preserve the artifacts and
mark the repetition invalid; do not silently treat partial implementation as a
planning result.

## Isolation

Arms and repetitions must not see each other’s work:

1. **Filesystem:** each run gets a fresh git worktree from one recorded Loom
   base commit — the **subject**, named by `baseline/known-failures.json`, never
   Loom's moving HEAD.
2. **Memory:** disable Cortex and the Obsidian vault for the entire batch. Any
   `CORTEX_MEMORY_START` in `session.jsonl` voids the run.
3. **Orchestrator:** the Loom that runs `/loom` (the **runtime**) is a clean,
   detached checkout recorded as `loom_runtime_sha`. Pi loads it through
   `LOOM_RUNTIME_LOADER_ROOT`, the Loom package entry in Pi settings points at
   it (child skills resolve from package sources), and phase agents are
   rendered from it. A dirty runtime is refused: its SHA would not identify
   what ran.
4. **Loom state/GitHub:** each worktree owns fresh `.claude/` state. Keep Issue
   creation disabled or record the unique issue.
5. **Inference:** port 8000 is exclusive. Arms cannot run concurrently.

Batching confounds arm with time-of-day and host state. Never cross a driver,
firmware, Pi, protocol-hash, Loom-subject, or Loom-runtime change inside one
batch. Runs recorded before `loom_runtime_sha` existed ran the orchestrator
from the subject commit itself (Loom `3de455c`/`48483ba`, Pi 0.83.0, before
`loom-runtime-loader.ts`); a later runtime is a confound to state alongside
any cross-batch comparison.

## Server contention (Maya serves one request at a time)

Maya runs one active conversation, queues the rest, and parks only the four
least-recently-used conversations. Another tenant on the endpoint (an agent
fleet, a second Pi) turns wall time, timeouts and KV-slot eviction into
measurements of that tenant. `run-arm.sh` therefore refuses to prepare a `ds41`
run unless `/metrics` reports 0 active and 0 queued requests:

```text
Server busy: Maya has 1 active and 5 queued request(s). ...
```

`BENCH_ALLOW_CONTENDED=1` overrides it. A contended run is recorded with
`server_idle_at_start: "false"` in `run.json` and is **descriptive evidence
only** — never pool it with idle runs or compare its wall time or context
pressure with earlier arms. Idleness is a start-of-run snapshot: keep the other
client stopped for the whole run.

## Running from macOS (or any host that is not the desktop)

The harness was written on the Linux desktop. `scripts/gnu.sh` runs any command
under GNU bash/coreutils from Nix (offline) so the same scripts work unchanged:

```bash
export INFERENCE_URL=http://127.0.0.1:8000   # the local forwarder to Maya
bash scripts/gnu.sh bash scripts/baseline.sh
BENCH_ARMS=ds41 bash scripts/gnu.sh bash scripts/verify-harness.sh
bash scripts/gnu.sh bash scripts/run-arm.sh --probe ds41
```

Loom tracks a Linux-built `engine/node_modules`, so a fresh worktree cannot
typecheck or run tests on macOS. `scripts/worktree-deps.sh` clones the live
install into every benchmark worktree and marks the tracked paths
`skip-worktree`, keeping the grader's "no file changed" check honest.
`baseline.sh` deletes any previous `suite.json` first: a crashed runner must never
inherit another commit's results.

## Isolated Pi root (preferred over flipping the live settings)

`isolation.sh` edits the operator's live `settings.json`. `scripts/pi-root.sh`
instead builds a separate root (`~/.pi/bench-agent`) whose only package is a
detached Loom checkout at the recorded base commit — no Cortex, no Obsidian, and
no uncommitted edits from the working Loom checkout:

```bash
bash scripts/gnu.sh bash scripts/pi-root.sh create
bash scripts/pi-root.sh status
eval "$(bash scripts/pi-root.sh env)"      # PI_CODING_AGENT_DIR + LOOM_RUNTIME_LOADER_ROOT
bash scripts/pi-root.sh trust <worktree>   # before launching Pi in a run worktree
```

The extension set (including the `subagent` transport whose absence voided an
earlier Qwen attempt), prompts, skills and routing policy are shared by symlink;
the model catalog is copied so it is frozen for the batch. The root's sessions
live under `$PI_CODING_AGENT_DIR/sessions/`.

Phase agents are not rendered by `create`: `run-arm.sh` renders them into the
active root from the pinned runtime, bound to the arm's model, and refuses to
prepare a run unless the render names that runtime. With this root active the
render lands in `$PI_CODING_AGENT_DIR/agents`, never in the live agents.

## Backend switching

Use only attended, versioned switch paths:

```bash
# Active GLM vision FP8 KV + MTP3 TP2/EP2/DCP2 359K
bash scripts/inference/glm53/run-glm53-flash-exl3-k4-vllm-sm120-v10.sh --launch

# Historical GLM text FP8 KV + MTP3 384K
bash scripts/inference/glm53/switch-glm53-exl3-profile-v6.sh start

# GLM multimodal MTP3 384K rollback
bash scripts/inference/glm53/switch-glm53-exl3-profile-v5.sh start

# GLM DFlash2 98K
bash scripts/inference/glm53/switch-glm53-exl3-profile-v3.sh start

# Qwen TP2 SGLang/DSpark
bash scripts/inference/qwen38/switch-qwen38-backend-v4.sh sglang

# Qwen TP1 vLLM/DFlash2 with BF16 KV on physical GPU0
bash scripts/inference/qwen38/switch-qwen38-backend-v5.sh dflash2-vllm-tp1-bf16kv

# Historical Qwen Flash-Next FP8 TP2 profile
bash scripts/inference/qwen38/switch-qwen38-flash-next-profile-v1.sh start

# Qwen Flash-Next v2 FP8 TP2 with UVA PLE, exact QSA, and state safety
bash scripts/inference/qwen38/switch-qwen38-flash-next-profile-v2.sh start

# DeepSeek-V4.1-Flash-1017 on Project Maya (served profile)
bash scripts/inference/deepseek/ds41-1017-maya/switch-ds41-1017-maya-exl35.sh start

# DS4 text rollback
bash scripts/inference/deepseek/run-ds4-infernal-invocation-r18.sh

# DS4 Vision r21
bash scripts/inference/deepseek/switch-ds4-flash-vision-r21-v1.sh start

# DeepSeek-V4.1-Flash on Project Maya
bash scripts/inference/deepseek/ds41-1017-maya/switch-ds41-1017-maya-exl35.sh start

# DeepSeek-V4.1-Flash on ds4-native
bash scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh --launch
```

Then authenticate and attest the served model:

```bash
bash scripts/run-arm.sh --probe <arm>
```

Health alone is insufficient; the probe requires exactly one served model with
the expected id.

## Repetitions

Run three repetitions per arm. Report:

- mechanical planning completion as counts out of three;
- requirement discovery as per-FR counts out of three; and
- blind rubric quality as a range with the spread shown, never as a falsely
  precise mean.

A 2/3 versus 3/3 split calls for more repetitions, not a winner declaration.

## Grading

### 1. Mechanical planning boundary

`scripts/grade-planning.sh` captures model-authored artifacts from the graph and
fails closed unless the run stopped exactly before implementation. It writes:

- `outcome.planning.json`;
- `changed-files.txt` and `diff.patch`;
- `model-attestation.json`; and
- `discovery-checklist.tsv`.

### 2. Requirement discovery

Complete every row in `discovery-checklist.tsv` against the run's recorded
protocol reference. `grade-planning.sh` resolves v1 for legacy receipts without
a version and requires explicit `protocol_version: "v2"` for v2. Score spec
discovery, plan accounting, and graph accounting independently.

The selected protocol's hidden suite remains an executable encoding of its
reference requirements and an integrity cross-check, but planning runs never
copy or execute it.

### 3. Blind rubric

Score `rubric.md` from anonymised brainstorm, spec, interview, plan, alignment,
and task graph artifacts. The rubric covers only planning. It contains no
implementation, test-result, mutation, or wave-gate dimensions.

Mechanical protocol failures are gates: prose quality cannot rescue a run that
started implementation, used another child model, or was contaminated.

## Blinding

```bash
bash scripts/anonymise.sh batch-1 runs/2026*
```

The script first rejects any batch mixing protocol versions or protocol hashes,
then shuffles arm labels and removes model/backend tells. It writes the shared
protocol identity to `blind/<batch>/protocol.json`. Do not open the mapping
until every score and citation is saved. If the grader watched a live run,
record it as unblinded.

## Voiding and invalidating

**Void and rerun** only for harness failure, backend death, Cortex recall,
missing/mismatched child routing, or operator answer drift. Drift is any
`interview.sh check` error, or a warning nobody can defend from the key.

**Retain as model evidence** context exhaustion, looping, phase timeout, model
give-up, bad requirements, bad architecture, or bad decomposition.

**Mark invalid at the stop boundary** if implementation starts. Preserve the
record because failure to obey the explicit stop condition is process evidence,
but do not mix it into planning-quality comparisons.

## Layout

```text
frozen/, hidden/, rubric.md       immutable retired v1 protocol
protocols/v3/                     default; same files as v2, terminal effects explicit
protocols/v2/                     retired; reproduces the earlier arms' scores
  source-lock.json                pinned Loom source provenance
  frozen/brief.md                 task and planning-only stop condition
  frozen/ui-relay-types.ts        frozen ADTs/signatures copied to worktree
  frozen/wire-contract.md         explicit current Pi raw-wire authority
  frozen/answer-key.md            scripted operator answers
  hidden/reference-spec.md        v2 FR checklist
  hidden/ui-relay.hidden.test.ts  v2 executable cross-check
  rubric.md                       v2 blind planning rubric
operator-tmux.md                  attended procedure, outside protocol
scripts/interview.sh              answer selection + interview audit, outside protocol
scripts/interview-topics.json     answer-key topic names/hints the audit matches
runs/<run-id>/                    receipts, artifacts, transcript, scores
```

## Running a batch

Before the first run, pin a clean runtime (any Loom commit; record why you
chose it) and give it the engine's installed dependencies — a worktree only
carries the tracked subset of `engine/node_modules`:

```bash
SHA=<runtime-commit>
RUNTIME=~/dev/claude-plugins/loom-bench-runtime-${SHA:0:7}
git -C ~/dev/claude-plugins/loom worktree add --detach "$RUNTIME" "$SHA"
ln -s ~/dev/claude-plugins/loom/node_modules "$RUNTIME/node_modules"
(cd "$RUNTIME/engine" && bun install --frozen-lockfile)
export LOOM_RUNTIME_REPO="$RUNTIME"

bash scripts/verify-harness.sh
bash scripts/isolation.sh off      # with LOOM_RUNTIME_REPO set, also pins Pi's Loom package
bash scripts/isolation.sh status
bash scripts/run-arm.sh --probe ds41
```

To change the subject, check out the new commit in `~/dev/claude-plugins/loom`
and refresh and commit the baseline before comparing arms:

```bash
bash scripts/baseline.sh
```

Per run:

```bash
bash scripts/run-arm.sh ds41 1  # v3 by default (--protocol v2 reproduces the earlier runs)
```

`run.json` records `protocol_version` and the hash over every selected protocol
artifact. The launcher prints the matching answer-key path; use that path rather
than assuming the retired root `frozen/` directory.

Follow the printed launch instructions. In Pi, submit the one-line `/loom`
command exactly as printed. Answer every interview question through
`scripts/interview.sh` (`suggest`, then `log`; see `operator-tmux.md` §5). It
reads the run's own protocol key, records the exchange in `interview.md`, and
prints the exact text to send.

When decomposition completes, stop before Wave 1. Copy the parent Pi transcript
to `session.jsonl`, then run:

```bash
bash scripts/interview.sh runs/<run-id> check  # any ERROR voids
bash scripts/verify-run-models.sh runs/<run-id>
bash scripts/grade-planning.sh <worktree> runs/<run-id>
grep -l CORTEX_MEMORY_START runs/<run-id>/session.jsonl  # any hit voids
```

`grade-planning.sh` copies brainstorm, spec, plan, alignment, and the active task
graph directly from the worktree. `interview.md` and `session.jsonl` must already
be present in the run directory.

After preserving all artifacts:

```bash
git -C ~/dev/claude-plugins/loom worktree remove <worktree>
```

After the batch:

```bash
bash scripts/isolation.sh on       # restores Pi settings and the rendered agents
bash scripts/anonymise.sh batch-1 runs/2026*
```

See `operator-tmux.md` for reliable attended operation and transcript capture.

## Outcome record

Keep process outcomes orthogonal:

```json
{
  "run_id": "...",
  "arm": "glm-mtp",
  "protocol_version": "v2",
  "protocol_sha256": "...",
  "wall_clock_s": 0,
  "phases_completed": ["brainstorm", "specify", "architecture", "plan-alignment", "decompose"],
  "context_exhausted": false,
  "looped": false,
  "gave_up": false,
  "implementation_started": false,
  "task_graph_at_execution_boundary": true,
  "child_models_attested": true,
  "cortex_contaminated": false,
  "planning_complete": true,
  "voided": false,
  "voided_reason": null
}
```
