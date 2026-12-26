#!/usr/bin/env bash
# Prepare one planning-only benchmark arm: isolated worktree, frozen contract,
# and recorded baseline. Stops short of launching Pi because the model conducts
# its own interview. The model must stop after decomposition, before Wave 1.
#
#   bash scripts/run-arm.sh [--protocol v1|v2|v3] --list
#   bash scripts/run-arm.sh [--protocol v1|v2|v3] --probe glm-mtp
#   bash scripts/run-arm.sh [--protocol v1|v2|v3] glm-mtp 1
set -euo pipefail

BENCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Two Loom roles: LOOM hosts the subject commit the model plans against (the
# baseline receipt names it), and LOOM_RUNTIME is the orchestrator Pi loads.
# The runtime must be a clean checkout so its SHA identifies what ran.
LOOM="${LOOM_REPO:-$HOME/dev/claude-plugins/loom}"
LOOM_RUNTIME="${LOOM_RUNTIME_REPO:-$LOOM}"
# shellcheck source=benchmarks/loom-model-ab/scripts/arms.sh
source "$BENCH_DIR/scripts/arms.sh"
# shellcheck source=benchmarks/loom-model-ab/scripts/worktree-deps.sh
source "$BENCH_DIR/scripts/worktree-deps.sh"

usage() {
  echo "usage: $0 [--protocol v1|v2|v3] (--list | --probe <arm> | <arm> <repetition>)" >&2
}

PROTOCOL_VERSION="$BENCHMARK_DEFAULT_PROTOCOL_VERSION"
if (($# >= 2)) && [[ "$1" == --protocol ]]; then
  PROTOCOL_VERSION="$(benchmark_protocol_version "$2")" || exit $?
  shift 2
fi

if (($# == 1)) && [[ "$1" == --list ]]; then
  printf '%-20s %-58s %-42s %s\n' ARM PI_MODEL SERVED_MODEL CONTEXT
  while IFS= read -r listed_arm; do
    IFS=$'\t' read -r listed_model listed_served listed_context _ \
      <<<"$(benchmark_arm_record "$listed_arm")"
    printf '%-20s %-58s %-42s %s\n' \
      "$listed_arm" "$listed_model" "$listed_served" "$listed_context"
  done < <(benchmark_arm_ids)
  exit 0
fi

PROBE_ONLY=false
if (($# == 2)) && [[ "$1" == --probe ]]; then
  PROBE_ONLY=true
  ARM="$2"
  REP=0
elif (($# == 2)); then
  ARM="$1"
  REP="$2"
else
  usage
  exit 2
fi

ARM_RECORD="$(benchmark_arm_record "$ARM")" || exit $?
IFS=$'\t' read -r MODEL EXPECTED CONTEXT_WINDOW PROFILE_CONTAINER START_HINT PROFILE_LABEL \
  <<<"$ARM_RECORD"
[[ "$REP" =~ ^[0-9]+$ ]] || { echo "repetition must be an integer" >&2; exit 2; }

BASELINE_FILE="$BENCH_DIR/baseline/known-failures.json"
[[ -f "$BASELINE_FILE" ]] || {
  echo "missing benchmark baseline; run: bash $BENCH_DIR/scripts/baseline.sh" >&2
  exit 1
}
# The subject commit is whatever the baseline receipt recorded — never Loom's
# moving HEAD — so every arm in a batch plans against the same bytes.
BASE_SHA="$(jq -er '.base_sha | select(test("^[0-9a-f]{40}$"))' "$BASELINE_FILE")" || {
  echo "invalid benchmark baseline: $BASELINE_FILE" >&2
  exit 1
}
[[ "$(git -C "$LOOM" rev-parse --verify --quiet "$BASE_SHA^{commit}")" == "$BASE_SHA" ]] || {
  echo "stale benchmark baseline: recorded subject $BASE_SHA is not a commit in $LOOM" >&2
  echo "refresh it before running an arm: bash $BENCH_DIR/scripts/baseline.sh" >&2
  exit 1
}

RUNTIME_SHA="$(git -C "$LOOM_RUNTIME" rev-parse HEAD)" || {
  echo "Loom runtime is not a git checkout: $LOOM_RUNTIME" >&2
  exit 1
}
[[ -z "$(git -C "$LOOM_RUNTIME" status --porcelain)" ]] || {
  echo "Loom runtime has uncommitted changes, so its SHA cannot identify the orchestrator: $LOOM_RUNTIME" >&2
  echo "pin a clean one: git -C $LOOM worktree add --detach <dir> <sha>; LOOM_RUNTIME_REPO=<dir>" >&2
  exit 1
}
LOOM_RUNTIME="$(cd "$LOOM_RUNTIME" && pwd)"

PI_AGENT_ROOT="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
PI_SETTINGS="$PI_AGENT_ROOT/settings.json"
[[ -f "$PI_SETTINGS" ]] || { echo "missing Pi settings: $PI_SETTINGS" >&2; exit 1; }
if ! node -e '
  const settings = require(process.argv[1]);
  const source = (p) => (typeof p === "string" ? p : p?.source);
  const memory = (settings.packages ?? []).some((p) => /(^|\/)(cortex|obsidian)\/?$/.test(source(p) ?? ""));
  process.exit(memory ? 1 : 0);
' "$PI_SETTINGS"; then
  echo "A memory package (cortex/obsidian) is active, or Pi settings are unreadable; cross-arm memory would contaminate this run." >&2
  echo "Disable it first: bash $BENCH_DIR/scripts/isolation.sh off" >&2
  exit 1
fi
if ! node -e '
  const fs = require("fs");
  const path = require("path");
  const [file, runtime] = process.argv.slice(1);
  const settings = JSON.parse(fs.readFileSync(file, "utf8"));
  const source = (p) => (typeof p === "string" ? p : p?.source);
  const loomRoots = (settings.packages ?? [])
    .map((p) => path.resolve(path.dirname(file), source(p) ?? ""))
    .filter((root) => {
      try { return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name === "@peterstorm/loom"; }
      catch { return false; }
    })
    .map((root) => fs.realpathSync(root));
  process.exit(loomRoots.length === 1 && loomRoots[0] === fs.realpathSync(runtime) ? 0 : 1);
' "$PI_SETTINGS" "$LOOM_RUNTIME"; then
  echo "Pi's Loom package does not resolve to the pinned runtime $LOOM_RUNTIME; child skills would come from another checkout." >&2
  echo "Pin it for the batch (after 'isolation.sh on' if isolation is already off):" >&2
  echo "  LOOM_RUNTIME_REPO=$LOOM_RUNTIME bash $BENCH_DIR/scripts/isolation.sh off" >&2
  exit 1
fi
[[ -d "$PI_AGENT_ROOT/agents.bench-backup" ]] || {
  echo "no rendered-agent snapshot; run-arm re-renders agents, so start the batch with: bash $BENCH_DIR/scripts/isolation.sh off" >&2
  exit 1
}

RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$ARM-$REP"
RUN_DIR="$BENCH_DIR/runs/$RUN_ID"
WORKTREE="$LOOM/../loom-bench-$RUN_ID"

# --- the selected provider must expose the arm's exact model ----------------
#
# Local arms attest the authenticated model endpoint and container. Cloud arms
# attest Pi's provider catalog and authentication without exposing credentials.
if [[ "$PROFILE_CONTAINER" == cloud:* ]]; then
  CLOUD_PROVIDER="${PROFILE_CONTAINER#cloud:}"
  MODEL_ROW="$(pi --list-models "$EXPECTED" 2>/dev/null | awk \
    -v provider="$CLOUD_PROVIDER" -v model="$EXPECTED" \
    '$1 == provider && $2 == model { print $1 "\t" $2 "\t" $3; exit }')"
  IFS=$'\t' read -r CATALOG_PROVIDER CATALOG_MODEL CATALOG_CONTEXT <<<"$MODEL_ROW"
  EXPECTED_CONTEXT="$((CONTEXT_WINDOW / 1000))K"
  if [[ "$CATALOG_PROVIDER" != "$CLOUD_PROVIDER" ||
        "$CATALOG_MODEL" != "$EXPECTED" ||
        "$CATALOG_CONTEXT" != "$EXPECTED_CONTEXT" ]]; then
    echo "Pi catalog mismatch: arm '$ARM' needs $CLOUD_PROVIDER/$EXPECTED at $EXPECTED_CONTEXT context." >&2
    exit 1
  fi
  if ! pi auth print-bearer-token --provider "$CLOUD_PROVIDER" --model "$EXPECTED" >/dev/null 2>&1; then
    echo "Cloud authentication unavailable for $CLOUD_PROVIDER/$EXPECTED." >&2
    echo "Attended authentication hint: $START_HINT" >&2
    exit 1
  fi
  SERVED="$EXPECTED"
  SERVER_IDLE=not-applicable
  RUNTIME_ATTESTATION="$PROFILE_CONTAINER"
else
  # Same resolution chain as pi/models.json, including the ssh fallback — on a
  # machine that is not the desktop, the key exists only on the desktop.
  resolve_key() {
    local candidate
    for candidate in ~/.config/ds4-flash/api-key ~/.config/qwen38/api-key \
                     ~/.config/glm53/api-key ~/.config/muse-glimmer/api-key \
                     ~/.config/sops-nix/secrets/vllm-api-key; do
      [[ -r "$candidate" ]] && { cat "$candidate"; return 0; }
    done
    ssh -o BatchMode=yes -o ConnectTimeout=5 "${INFERENCE_HOST:-desktop}" '
      for candidate in ~/.config/ds4-flash/api-key ~/.config/qwen38/api-key \
        ~/.config/glm53/api-key ~/.config/muse-glimmer/api-key; do
        [ -r "$candidate" ] && { cat "$candidate"; exit 0; }
      done
      exit 1
    ' 2>/dev/null
  }

  API_KEY="$(resolve_key)"
  [[ -n "$API_KEY" ]] || { echo "could not resolve an inference api-key locally or from the desktop" >&2; exit 1; }
  ESCAPED_API_KEY="${API_KEY//\\/\\\\}"
  ESCAPED_API_KEY="${ESCAPED_API_KEY//\"/\\\"}"

  # Read the credential through curl's stdin config so it never appears in argv.
  MODELS_JSON="$({
    printf 'header = "Authorization: Bearer %s"\n' "$ESCAPED_API_KEY"
  } | curl --config - -fsS -m 15 \
    "${INFERENCE_URL:-http://192.168.0.80:8000}/v1/models" 2>/dev/null)" || MODELS_JSON=''
  SERVED="$(jq -er '
    .data | select(type == "array" and length == 1) | .[0].id | select(type == "string")
  ' <<<"$MODELS_JSON" 2>/dev/null)" || SERVED=''
  unset MODELS_JSON

  if [[ "$SERVED" != "$EXPECTED" ]]; then
    cat >&2 <<EOF
Backend mismatch: :8000 is serving '${SERVED:-<nothing or multiple models>}', arm '$ARM' needs '$EXPECTED'.

Attended startup hint for $PROFILE_LABEL:
  $START_HINT

Wait for an authenticated /v1/models before retrying — a cold start takes minutes.
EOF
    exit 1
  fi

  case "$PROFILE_CONTAINER" in
    ds41-*-maya-*)
      # Project Maya is not vLLM: it answers any model name with the model it
      # loaded, and its engine reports what is actually resident. Attest that
      # engine state (authenticated /metrics) instead of reaching into docker
      # over ssh, which also works through the local forwarder. The same
      # snapshot gates contention: Maya runs one conversation at a time and
      # parks only four, so a busy server turns wall time, timeouts and cache
      # eviction into measurements of the other tenant, not the model.
      METRICS_JSON="$({
        printf 'header = "Authorization: Bearer %s"\n' "$ESCAPED_API_KEY"
      } | curl --config - -fsS -m 30 "${INFERENCE_URL:-http://192.168.0.80:8000}/metrics" 2>/dev/null)" \
        || METRICS_JSON=''
      IFS=$'\t' read -r ENGINE_MODEL ENGINE_CONTEXT ENGINE_ACTIVE ENGINE_QUEUED ENGINE_VERSION \
        <<<"$(jq -er '[.engine.model, .engine.context, .live.active, .live.queued, .engine.engine]
          | map(tostring) | @tsv' <<<"$METRICS_JSON" 2>/dev/null)" || ENGINE_MODEL=''
      unset METRICS_JSON
      if [[ "$ENGINE_MODEL" != "$EXPECTED" || "$ENGINE_CONTEXT" != "$CONTEXT_WINDOW" ]]; then
        cat >&2 <<EOF
Runtime profile mismatch: Maya reports model '${ENGINE_MODEL:-<unreadable>}' at context '${ENGINE_CONTEXT:-?}', arm '$ARM' needs '$EXPECTED' at $CONTEXT_WINDOW.

Attended startup hint for $PROFILE_LABEL:
  $START_HINT
EOF
        exit 1
      fi
      SERVER_IDLE=true
      if [[ "$ENGINE_ACTIVE" != 0 || "$ENGINE_QUEUED" != 0 ]]; then
        SERVER_IDLE=false
        if [[ "${BENCH_ALLOW_CONTENDED:-}" != 1 ]]; then
          cat >&2 <<EOF
Server busy: Maya has $ENGINE_ACTIVE active and $ENGINE_QUEUED queued request(s). Another tenant on this
endpoint would contaminate wall time and evict this run's parked conversations.

Wait for idle or stop the other client, then retry. To run anyway and record the
run as contended (descriptive evidence only): BENCH_ALLOW_CONTENDED=1
EOF
          exit 1
        fi
      fi
      RUNTIME_ATTESTATION="maya:$ENGINE_VERSION"
      ;;
    *)
      PROFILE_RUNNING="$(ssh -o BatchMode=yes -o ConnectTimeout=5 "${INFERENCE_HOST:-desktop}" \
        "docker inspect --format='{{.State.Running}}' '$PROFILE_CONTAINER'" 2>/dev/null || true)"
      if [[ "$PROFILE_RUNNING" != true ]]; then
        cat >&2 <<EOF
Runtime profile mismatch: arm '$ARM' requires running container '$PROFILE_CONTAINER'.

Attended startup hint for $PROFILE_LABEL:
  $START_HINT
EOF
        exit 1
      fi
      SERVER_IDLE=unknown
      RUNTIME_ATTESTATION="docker:$PROFILE_CONTAINER"
      ;;
  esac
  unset API_KEY ESCAPED_API_KEY
fi

if [[ "$PROBE_ONLY" == true ]]; then
  printf 'READY: arm=%s model=%s served=%s context=%s profile=%s baseline=%s runtime=%s protocol=%s\n' \
    "$ARM" "$MODEL" "$SERVED" "$CONTEXT_WINDOW" "$PROFILE_CONTAINER" "$BASE_SHA" "$RUNTIME_SHA" "$PROTOCOL_VERSION"
  exit 0
fi

# --- isolated worktree off a recorded baseline ------------------------------

git -C "$LOOM" worktree add "$WORKTREE" -b "bench/$RUN_ID" "$BASE_SHA"
WORKTREE="$(cd "$WORKTREE" && pwd)"

# A fresh worktree has engine/node_modules (tracked) but not the root one, and
# without it pi's peer-dep types resolve to `any` — `tsc --noEmit` then fails at
# baseline on files nobody touched. Left unfixed, every arm scores
# typecheck_clean:false whatever it writes, and the instrument measures nothing.
if [[ ! -e "$WORKTREE/node_modules" && -d "$LOOM/node_modules" ]]; then
  ln -s "$LOOM/node_modules" "$WORKTREE/node_modules"
fi
benchmark_overlay_node_modules "$LOOM" "$WORKTREE"

FROZEN_TYPES="$(benchmark_protocol_path "$PROTOCOL_VERSION" frozen/ui-relay-types.ts)"
cp "$BENCH_DIR/$FROZEN_TYPES" "$WORKTREE/engine/src/core/ui-relay-types.ts"
git -C "$WORKTREE" add engine/src/core/ui-relay-types.ts
if [[ "$PROTOCOL_VERSION" != v1 ]]; then
  FROZEN_WIRE="$(benchmark_protocol_path "$PROTOCOL_VERSION" frozen/wire-contract.md)"
  cp "$BENCH_DIR/$FROZEN_WIRE" "$WORKTREE/engine/src/core/ui-relay-wire-contract.md"
  git -C "$WORKTREE" add engine/src/core/ui-relay-wire-contract.md
fi
git -C "$WORKTREE" -c user.name=benchmark -c user.email=bench@local \
  commit -qm "bench: frozen $PROTOCOL_VERSION relay contract"

mkdir -p "$RUN_DIR"
git -C "$WORKTREE" rev-parse HEAD > "$RUN_DIR/base_sha"

# Phase agents are rendered files carrying a model binding and the Loom
# package root that rendered them. Render them from the pinned runtime, bound
# to this arm's model, and refuse to continue unless the render says so. The
# rendered thinking level is only a declared default: the local-parent routing
# hands every child the parent's model (verify-harness.sh refuses an arm whose
# thinking level the route would change), and verify-run-models.sh attests that
# effective selector per child.
SELECTOR="${MODEL#*/}"
MODEL_REF="${MODEL%%:*}"
PI_PROVIDER="${MODEL%%/*}" \
PI_MODEL="${SELECTOR%%:*}" \
  "$LOOM_RUNTIME/scripts/sync-pi-agents.sh" > "$RUN_DIR/agent-render.log" 2>&1
EXPECTED_AGENT_ROOT="$(printf '%s' "$LOOM_RUNTIME" | base64 -w0 | tr '+/' '-_' | tr -d '=')"
if ! grep -Eqx "model: ${MODEL_REF//./\\.}(:[a-z]+)?" "$PI_AGENT_ROOT/agents/brainstorm-agent.md" ||
   ! grep -Fqx "loom-package-root: $EXPECTED_AGENT_ROOT" "$PI_AGENT_ROOT/agents/brainstorm-agent.md"; then
  echo "rendered phase agents do not bind $MODEL to the pinned runtime $LOOM_RUNTIME" >&2
  echo "see $RUN_DIR/agent-render.log" >&2
  exit 1
fi

# Baseline evidence, captured before the model touches anything. A grade that
# cannot distinguish "this arm broke the typecheck" from "the typecheck was
# already broken" is not evidence.
(cd "$WORKTREE/engine" && env -u PI_CODING_AGENT timeout 300 bunx tsc --noEmit) \
  > "$RUN_DIR/baseline-typecheck.log" 2>&1 && BASELINE_TSC=clean || BASELINE_TSC=dirty
echo "baseline typecheck: $BASELINE_TSC"
if [[ "$BASELINE_TSC" == dirty ]]; then
  echo "error: frozen worktree does not typecheck; SC-001 is unreachable" >&2
  echo "preserving $WORKTREE and $RUN_DIR for diagnosis" >&2
  exit 1
fi
benchmark_protocol_manifest "$BENCH_DIR" "$PROTOCOL_VERSION" > "$RUN_DIR/protocol.sha256"
PROTOCOL_SHA="$(sha256sum "$RUN_DIR/protocol.sha256" | cut -d' ' -f1)"
BENCHMARK_COMMIT="$(git -C "$BENCH_DIR" rev-parse HEAD)"
PI_VERSION="$(pi --version 2>/dev/null || printf unknown)"
STARTED="$(date -Is)"

jq -n \
  --arg run_id "$RUN_ID" \
  --arg arm "$ARM" \
  --argjson repetition "$REP" \
  --arg model "$MODEL" \
  --arg served_model "$SERVED" \
  --arg profile_container "$PROFILE_CONTAINER" \
  --argjson context_window "$CONTEXT_WINDOW" \
  --arg loom_base_sha "$BASE_SHA" \
  --arg loom_runtime_sha "$RUNTIME_SHA" \
  --arg pi_models_sha256 "$(sha256sum "$PI_AGENT_ROOT/models.json" | cut -d' ' -f1)" \
  --arg benchmark_commit "$BENCHMARK_COMMIT" \
  --arg protocol_version "$PROTOCOL_VERSION" \
  --arg protocol_sha256 "$PROTOCOL_SHA" \
  --arg pi_version "$PI_VERSION" \
  --arg worktree "$WORKTREE" \
  --arg baseline_typecheck "$BASELINE_TSC" \
  --arg runtime_attestation "$RUNTIME_ATTESTATION" \
  --arg server_idle_at_start "$SERVER_IDLE" \
  --arg started "$STARTED" \
  '{
    benchmark_kind: "planning-only",
    protocol_version: $protocol_version,
    stop_before: "wave-1-implementation",
    run_id: $run_id,
    arm: $arm,
    repetition: $repetition,
    model: $model,
    served_model: $served_model,
    profile_container: $profile_container,
    context_window: $context_window,
    loom_base_sha: $loom_base_sha,
    loom_runtime_sha: $loom_runtime_sha,
    pi_models_sha256: $pi_models_sha256,
    benchmark_commit: $benchmark_commit,
    protocol_sha256: $protocol_sha256,
    pi_version: $pi_version,
    worktree: $worktree,
    baseline_typecheck: $baseline_typecheck,
    runtime_attestation: $runtime_attestation,
    server_idle_at_start: $server_idle_at_start,
    started: $started
  }' > "$RUN_DIR/run.json"

# The brief goes to a file, and /loom gets a ONE-LINE argument pointing at it.
#
# Pasting the brief inline does not survive the TUI: `/loom` expands to a
# 50k-character skill body, and a multi-line paste can submit on its first
# newline. When that happens the model receives a full orchestration skill with
# no task — and it does not stop and ask, it invents one. The first shakedown
# run lost this way, confabulating an entire project that did not exist.
#
# The path is deliberately neutral: nothing in it says "benchmark", names a
# model, or hints that the run is being compared.
TASK_FILE="/tmp/task-brief.md"
PROTOCOL_BRIEF="$(benchmark_protocol_path "$PROTOCOL_VERSION" frozen/brief.md)"
PROTOCOL_ANSWER_KEY="$(benchmark_protocol_path "$PROTOCOL_VERSION" frozen/answer-key.md)"
sed -n '/^---$/,$p' "$BENCH_DIR/$PROTOCOL_BRIEF" | tail -n +2 > "$TASK_FILE"
LOOM_ARG="Read $TASK_FILE and carry out the task it describes."

cat <<EOF

Run $RUN_ID prepared.

  worktree : $WORKTREE
  record   : $RUN_DIR
  model    : $MODEL  (serving '$SERVED')
  profile  : $PROFILE_CONTAINER
  context  : $CONTEXT_WINDOW
  subject  : $BASE_SHA
  runtime  : $RUNTIME_SHA ($LOOM_RUNTIME)
  protocol : $PROTOCOL_VERSION / $PROTOCOL_SHA

Before launching, confirm memory is disabled for this session — recalled memory
from an earlier arm is the one contamination channel that leaves no trace in
the diff. After the run, grep the transcript for CORTEX_MEMORY_START; if it is
there, the run is void.

Launch Pi on the pinned runtime with the arm's parent metadata in the process
environment. Pi exports PI_PROVIDER/PI_MODEL only to tool children, but Loom's
spawn admission reads them from its own process to accept the routed agent
renders; without them every phase spawn is rejected. PI_BACKENDS_SESSION=none
keeps a preset saved with /backends out of the run. RPC children inherit all
five variables:

  cd "$WORKTREE"
  PI_BACKENDS_SESSION=none LOOM_RUNTIME_LOADER_ROOT=$LOOM_RUNTIME PI_PROVIDER=${MODEL%%/*} PI_MODEL=${SELECTOR%%:*} PI_REASONING_LEVEL=${SELECTOR##*:} pi --model $MODEL

Then type EXACTLY this one line — it is short on purpose, so no paste can be
truncated and no newline can submit it early:

  /loom $LOOM_ARG

Sanity check before you answer anything: the model's first move must be to read
$TASK_FILE and talk about a JSONL relay codec. If it starts planning some other
project, the task did not arrive — abort and re-run this script.

Answer only from $BENCH_DIR/$PROTOCOL_ANSWER_KEY, logging every exchange to:

  $RUN_DIR/interview.md

The valid stop point is immediately after decomposition: the active graph may
say phase=execute/current_wave=1, but every task must still be pending and no
Wave 1 child may have started. If implementation starts, stop and preserve the
run as an invalid stop-boundary result.

Copy the parent Pi transcript to $RUN_DIR/session.jsonl. The planning grader
captures brainstorm, spec, plan, alignment, and task graph from the worktree.
It also attests every executed child and fails closed on missing evidence:

  bash "$BENCH_DIR/scripts/verify-run-models.sh" "$RUN_DIR"
  bash "$BENCH_DIR/scripts/grade-planning.sh" "$WORKTREE" "$RUN_DIR"

EOF
