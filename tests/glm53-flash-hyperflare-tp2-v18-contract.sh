#!/usr/bin/env bash
# Static release contract for the GLM-5.3 v18 Hyperflare TP2 profile, the glm and
# uncensored primaries since 2026-12-08 (v17's before; the v17 image and its
# receipts stay the rollback).
#
# v18 serves v16's two Hyperflare checkpoints (v16, nvidia/GLM-5.3-Flash-FP4-Local,
# and uncensored, dealignai's converted) through upstream NVIDIA Hyperflare v0.7.2
# with hyperflare-recipes main (row-sharded prefill plus the GLM #107/#172/#173/
# #174 work) and FlashInfer main, in three prefill modes (pipelined, the default;
# rowshard; baseline), with the image's two local recipes patches (the host
# embedding and the row-shard headroom) pinned by digest, and every core exported
# with the NVFP4 MTP draft quantization (DRAFT_QUANT=nvfp4; off is the A/B).
# The contract proves, without Docker or a GPU, that every source is pinned once
# (glm53-v18-hyperflare/pins.sh) and checked by label everywhere it is used,
# that the image re-locks the recipes onto those pins and verifies the result,
# that export and run fail closed on the receipt, the signing key and the
# workstation, that v18 shares v16's switch transaction and gates rather than
# copying them, and that switch-primary.sh starts both variants through its
# switcher with the core and PCIe choice fixed, as Pi's catalog offers them.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GLM="$ROOT/scripts/inference/glm53"
OVERLAY="$GLM/glm53-v18-hyperflare"
PINS="$OVERLAY/pins.sh"
DOCKERFILE="$OVERLAY/Dockerfile"
BUILD="$GLM/build-glm53-flash-hyperflare-tp2-v18-image.sh"
EXPORT="$GLM/export-glm53-flash-hyperflare-tp2-v18.sh"
RUN="$GLM/run-glm53-flash-hyperflare-tp2-v18.sh"
SWITCH="$GLM/switch-glm53-hyperflare-tp2-v18.sh"
SWITCH_LIB="$GLM/hyperflare-switch.sh"
WORKSTATION="$GLM/hyperflare-workstation.sh"
V16_RUN="$GLM/run-glm53-flash-hyperflare-tp2-v16.sh"
V16_DL="$GLM/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
SWITCH_PRIMARY="$ROOT/scripts/inference/switch-primary.sh"
PI_MODELS="$ROOT/pi/models.json"
RUNBOOK="$ROOT/scripts/inference/runbooks/glm53-flash-hyperflare-tp2-v18-runbook-2026-12-08.md"
BRIDGE="$ROOT/scripts/inference/shared/hyperflare-metrics.py"

HFI="6c4fef4076fb52045cd1395552bcf4d3b9256ed8"
HFI_STALE_LOCK="31e273c80282ba5792a7496b56792bd1ea11bf6d"
HFR="b4d815a7c91bf691d3b7035f8de19ecf0a8ac280"
FI="1350807a0808dea317abb30d387a6503e893d401"
CONTAINER="glm53-flash-hyperflare-tp2-v18"
SERVED_MODEL="glm-5.3-flash-hyperflare-tp2-v18"
UNCENSORED_CONTAINER="glm53-flash-hyperflare-tp2-v18-uncensored"
UNCENSORED_SERVED_MODEL="glm-5.3-flash-hyperflare-tp2-v18-uncensored"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }
absent() { ! grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} must not contain: $2"; }

for file in "$PINS" "$DOCKERFILE" "$BUILD" "$EXPORT" "$RUN" "$SWITCH" "$SWITCH_LIB" "$WORKSTATION" "$RUNBOOK"; do
  [ -f "$file" ] || fail "missing ${file#"$ROOT"/}"
done
for script in "$BUILD" "$EXPORT" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script"
done
for lib in "$PINS" "$SWITCH_LIB" "$WORKSTATION"; do bash -n "$lib"; done

# --- one place for every pin ---------------------------------------------------------
# shellcheck source=scripts/inference/glm53/glm53-v18-hyperflare/pins.sh
source "$PINS"
[ "$V18_HYPERFLARE_INFERENCE_COMMIT" = "$HFI" ] || fail "hyperflare-inference pin drifted from $HFI (the v0.7.2 release)"
[ "$V18_RECIPES_COMMIT" = "$HFR" ] || fail "hyperflare-recipes pin drifted from $HFR (main 2026-12-08: GLM #107/#172/#173/#174, deepseek41 TP1/2/4 exports)"
[ "$V18_FLASHINFER_COMMIT" = "$FI" ] || fail "flashinfer pin drifted from $FI (the commit recipes $HFR locks: #276, #262, #283 merged)"
[ "$V18_RECIPES_LOCKED_HYPERFLARE_INFERENCE_COMMIT" = "$HFI_STALE_LOCK" ] || fail "the recorded stale lock commit drifted"
[ "${V18_VARIANTS[*]}" = "v16 uncensored" ] || fail "v18 must serve exactly v16's two Hyperflare variants"
[ "$(v18_variant_container v16)" = "$CONTAINER" ] || fail "container drifted from $CONTAINER"
[ "$(v18_variant_served v16)" = "$SERVED_MODEL" ] || fail "served id drifted from $SERVED_MODEL"
[ "$(v18_variant_container uncensored)" = "$UNCENSORED_CONTAINER" ] || fail "container drifted from $UNCENSORED_CONTAINER"
[ "$(v18_variant_served uncensored)" = "$UNCENSORED_SERVED_MODEL" ] || fail "served id drifted from $UNCENSORED_SERVED_MODEL"
# A variant's checkpoint directory is hyperflare-variants.sh's, the one v16's profiles export.
[ "$(hyperflare_variant_model v16)" = glm53-fp4-local ] || fail "v18's v16 must export the checkpoint directory glm53-fp4-local"
[ "$(hyperflare_variant_model uncensored)" = glm53-uncensored ] || fail "v18's uncensored must export glm53-uncensored"
[ "$V18_CHECKPOINT" = "nvidia/GLM-5.3-Flash-FP4-Local@76348ddb2be2e35e39ecfc00e75dc07703f4f3d5" ] ||
  fail "v18's checkpoint must be v16's pinned revision"
contains "$V16_DL" 'REV="76348ddb2be2e35e39ecfc00e75dc07703f4f3d5"'
# The signing key v18 pins is the one v16 pins (the export seeds v16's key).
contains "$V16_RUN" "SIGNING_KEY_FINGERPRINT=\"$V18_SIGNING_KEY_FINGERPRINT\""
# No script carries its own copy of a commit or of the patch-set digest: the pins
# file is the only home.
for script in "$DOCKERFILE" "$BUILD" "$EXPORT" "$RUN" "$SWITCH"; do
  for pin in "$HFI" "$HFR" "$FI" "$V18_RECIPES_PATCHES_DIGEST"; do absent "$script" "$pin"; done
  absent "$script" "${HFI:0:8}"
done
# The patch set is the files beside the Dockerfile, pinned by digest.
[ "$V18_RECIPES_PATCHES_DIR" = "$OVERLAY/patches/recipes" ] || fail "the patch set must live in the build context"
[ "$(v18_patches_digest "$V18_RECIPES_PATCHES_DIR")" = "$V18_RECIPES_PATCHES_DIGEST" ] ||
  fail "patches/recipes/ no longer matches V18_RECIPES_PATCHES_DIGEST; re-pin it in pins.sh"
for patch in 0001-glm53-host-embedding.patch 0002-glm53-row-shard-headroom.patch; do
  [ -f "$V18_RECIPES_PATCHES_DIR/$patch" ] || fail "patches/recipes/$patch is missing"
  grep -Fq "Applies to local-inference-lab/hyperflare-recipes $HFR" "$V18_RECIPES_PATCHES_DIR/$patch" ||
    fail "$patch must name the recipes commit it applies to"
done
bash "$ROOT/tests/glm53-v18-hyperflare-unit.sh" >/dev/null || fail "pins.sh failed its unit tests"

# --- image ---------------------------------------------------------------------------
grep -Eq '^FROM nvidia/cuda:13\.2\.1-devel-ubuntu24\.04@sha256:[0-9a-f]{64}$' "$DOCKERFILE" ||
  fail "CUDA base image is not digest-pinned 13.2.1-devel"
grep -Eq '^FROM ghcr\.io/astral-sh/uv:0\.11\.29@sha256:[0-9a-f]{64} AS uv$' "$DOCKERFILE" ||
  fail "uv image is not digest-pinned 0.11.29"
grep -Eq '^ARG RUSTUP_INIT_SHA256=[0-9a-f]{64}$' "$DOCKERFILE" || fail "rustup-init is not sha256-pinned"
contains "$DOCKERFILE" 'echo "$RUSTUP_INIT_SHA256  /tmp/rustup-init" | sha256sum -c -'
absent "$DOCKERFILE" 'sh.rustup.rs'
# The three sources and the patch-set digest are required build arguments with no
# default to fall back on.
for arg in HYPERFLARE_INFERENCE_COMMIT RECIPES_COMMIT FLASHINFER_COMMIT RECIPES_PATCHES_DIGEST; do
  grep -Eq "^ARG $arg\$" "$DOCKERFILE" || fail "ARG $arg must be declared without a default"
  contains "$BUILD" "--build-arg \"$arg=\$V18_"
done
# The patches: checked against the pin before the build and inside it, applied with
# --check first, in name order, and the patched parameter is proven present.
contains "$BUILD" '[ "$(v18_patches_digest "$V18_RECIPES_PATCHES_DIR")" = "$V18_RECIPES_PATCHES_DIGEST" ]'
contains "$DOCKERFILE" 'COPY patches/recipes/ /tmp/recipes-patches/'
contains "$DOCKERFILE" "cat -- /tmp/recipes-patches/*.patch | sha256sum"
contains "$DOCKERFILE" 'git apply --check "$patch" && git apply "$patch"'
contains "$DOCKERFILE" "{'host_embedding', 'row_shard_headroom'} <= f"
grep -Fq "grep -Eqx '[0-9a-f]{64}' <<<\"\$RECIPES_PATCHES_DIGEST\"" "$DOCKERFILE" ||
  fail "the Dockerfile must refuse a patch digest that is not a sha256"
contains "$DOCKERFILE" "grep -Eqx '[0-9a-f]{40}'"
contains "$DOCKERFILE" 'test "$(git rev-parse HEAD)" = "$HYPERFLARE_INFERENCE_COMMIT"'
contains "$DOCKERFILE" 'test "$(git rev-parse HEAD)" = "$RECIPES_COMMIT"'
contains "$DOCKERFILE" 'cargo build --locked --release'
contains "$DOCKERFILE" 'uv sync --locked --extra test'
# The re-lock: both [tool.uv.sources] entries (ignition, flashinfer-python) move
# from branch main to the exact rev — upstream's own bare flashinfer override
# hands resolution to the sources, so no override of ours is needed. The two sed
# expressions prove the rewrites; the resolved lock is asserted to carry the pins
# exactly (below). Every lock source is asserted and the version moves are
# recorded.
contains "$DOCKERFILE" "-e 's|^(ignition = "
contains "$DOCKERFILE" "-e 's|^(flashinfer-python = "
absent "$DOCKERFILE" '/tmp/uv.lock.pr55'
contains "$DOCKERFILE" '/tmp/uv.lock.base'
contains "$DOCKERFILE" 'hyperflare-inference.git?subdirectory=heliopause&rev=$HYPERFLARE_INFERENCE_COMMIT#$HYPERFLARE_INFERENCE_COMMIT'
contains "$DOCKERFILE" 'flashinfer.git?rev=$FLASHINFER_COMMIT#$FLASHINFER_COMMIT'
contains "$DOCKERFILE" '> relock.diff'
# The installed sources are the PRs': PR #151's kernels import, PR #55's parameters exist.
contains "$DOCKERFILE" 'k.segment_summarize; k.segment_finalize'
contains "$DOCKERFILE" "{'row_shard_prefill', 'row_shard_attention'} <= f"
contains "$DOCKERFILE" "{'draft_quantization', 'draft_projection_quantization'} <= f"
# Build caches never land in a layer (desktop's pool is nearly full).
contains "$DOCKERFILE" '--mount=type=tmpfs,target=/tmp/uv-cache'
contains "$DOCKERFILE" '--mount=type=tmpfs,target=/tmp/cargo-target'
contains "$BUILD" 'MIN_FREE_GIB="${MIN_FREE_GIB:-30}"'
# flare (Rust) finds its store via getpwuid, the exporter (Python) via $HOME.
contains "$DOCKERFILE" 'usermod -d /flare-home ubuntu'
contains "$DOCKERFILE" 'liburing-dev ninja-build'
for label in hyperflare-commit recipes-commit flashinfer-commit recipes-patches; do
  contains "$DOCKERFILE" "ai.peterstorm.inference.$label=\$"
done
for script in "$BUILD" "$EXPORT" "$RUN"; do
  contains "$script" 'source "$SCRIPT_DIR/glm53-v18-hyperflare/pins.sh"'
  contains "$script" 'v18_image_matches_pins "$labels"'
done

# --- export --------------------------------------------------------------------------
contains "$EXPORT" 'VARIANT="$(v18_resolve_variant "${VARIANT:-v16}")" || exit 2'
# pipelined is the default: full rowshard does not export at TP2 on 96 GB GPUs.
for script in "$EXPORT" "$RUN" "$SWITCH"; do
  contains "$script" 'PREFILL="$(v18_resolve_prefill "${PREFILL:-pipelined}")" || exit 2'
  absent "$script" '${PREFILL:-rowshard}'
done
# The embedding placement: host by default, its flag from pins.sh, recorded in the
# receipt and labelled on the container.
contains "$EXPORT" 'EMBEDDING="$(v18_resolve_embedding "${EMBEDDING:-host}")" || exit 2'
contains "$EXPORT" 'mapfile -t EMBEDDING_FLAGS < <(v18_embedding_flags "$EMBEDDING")'
contains "$EXPORT" '${EMBEDDING_FLAGS[@]+"${EMBEDDING_FLAGS[@]}"}'
contains "$EXPORT" 'embedding=%s'
contains "$RUN" "EMBEDDING=\"\$(sed -n 's/^embedding=//p' \"\$CORE_RECEIPT\")\""
contains "$RUN" '"ai.peterstorm.inference.embedding=${EMBEDDING:-device}"'
contains "$RUN" '"$V18_LABEL_RP=$V18_RECIPES_PATCHES_DIGEST"'
# The core's own patch set, which can predate the image's (v18_receipt_core).
contains "$RUN" '"ai.peterstorm.inference.core-recipes-patches=${CORE_PATCHES:-none}"'
contains "$EXPORT" 'MODEL="$(hyperflare_variant_model "$VARIANT")"'
# A built variant is gated on its build receipt, the downloaded one on --verify.
contains "$EXPORT" 'if BUILD_RECEIPT="$(hyperflare_variant_build_receipt "$VARIANT")"; then'
contains "$EXPORT" '[ -r "$CKPT_HOST/config.json" ] && [ -r "$CKPT_HOST/$BUILD_RECEIPT" ]'
contains "$EXPORT" 'mapfile -t PREFILL_FLAGS < <(v18_prefill_flags "$PREFILL")'
contains "$EXPORT" '--prefill-chunk-size "$CHUNK" --mtp-draft-tokens 5'
# v0.7.2's recipe has no --mtp-only (argparse rejects it; 2026-12-08, the first window
# died on it): MTP-only graphs are the default and --include-no-mtp the opt-in, which
# the export must not pass (the serve side runs MTP 5).
absent "$EXPORT" '--mtp-only'
absent "$EXPORT" '--include-no-mtp'
# The draft precision: NVFP4 by default (recipes #174), off for the A/B, recorded
# in the receipt.
contains "$EXPORT" 'DRAFT_QUANT="${DRAFT_QUANT:-nvfp4}"'
contains "$EXPORT" '--draft-head-quantization nvfp4 --draft-projection-quantization nvfp4'
contains "$EXPORT" 'draft=%s'
contains "$EXPORT" '--gpus 0,1 --max-concurrency "$CONC"'
# The capacity defaults are the mode's (rowshard fits TP2 only text-only at 4 slots).
contains "$EXPORT" 'read -r DEFAULT_VISION DEFAULT_CONC < <(v18_prefill_capacity "$PREFILL")'
contains "$EXPORT" 'VISION="${VISION:-$DEFAULT_VISION}"'
contains "$EXPORT" 'CONC="${CONC:-$DEFAULT_CONC}"'
absent "$EXPORT" 'CONC="${CONC:-8}"'
contains "$EXPORT" 'ROOT_HOST="$CKPT_ROOT" "$SCRIPT_DIR/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh" --verify'
contains "$EXPORT" 'CKPT_ROOT="${CKPT_ROOT:-$HYPERFLARE_CHECKPOINT_ROOT}"'
contains "$EXPORT" '| tee "$LOG" || status=$?'
absent "$EXPORT" 'PIPESTATUS'
contains "$EXPORT" '-v "$CKPT_HOST:/ckpt/$MODEL:ro"'
contains "$EXPORT" '-e HOME=/flare-home -e HF_HUB_OFFLINE=1'
contains "$EXPORT" '--security-opt seccomp=unconfined'
contains "$EXPORT" '[ "$(id -u)" = 1000 ]'
# The export runs the recipes' CLI by module: .venv/bin/ignition is upstream's bare
# CLI (both packages declare the script), which registers no recipes. The image
# proves the module's registry holds glm53.
contains "$EXPORT" '--entrypoint /opt/hyperflare-recipes/.venv/bin/python "$V18_IMAGE"'
contains "$EXPORT" '-m hyperflare_recipes.cli export "/ckpt/$MODEL"'
absent "$EXPORT" '.venv/bin/ignition'
contains "$DOCKERFILE" "assert 'glm53' in n"
contains "$DOCKERFILE" '.venv/bin/python -m hyperflare_recipes.cli export --help'
absent "$DOCKERFILE" '&& .venv/bin/ignition export'
[ "$V18_DEFAULT_ROOT" = /models/nvme2/glm53-hyperflare-v18 ] || fail "the default state root drifted from the second NVMe's"
for script in "$EXPORT" "$RUN"; do contains "$script" 'V18_ROOT="${V18_ROOT:-$V18_DEFAULT_ROOT}"'; done
absent "$EXPORT" 'FLARE_HOME="/models/glm53-hyperflare/flare-home"'
for script in "$EXPORT" "$RUN"; do
  contains "$script" 'PROFILE="$(v18_profile "$VARIANT" "$PREFILL")"'
  contains "$script" 'CORE_RECEIPT="$V18_ROOT/core-$PROFILE.txt"'
done
contains "$EXPORT" 'entry="$(v18_entry_from_export_log "$MODEL" <"$LOG")"'
contains "$EXPORT" "printf 'variant=%s\\nmodel=%s\\ncore=%s"
contains "$EXPORT" 'install -m 600 "$SIGNING_KEY_SOURCE/$file" "$key_dir/$file"'
contains "$EXPORT" 'cmp -s "$key_dir/development-signing-key.pem" "$SIGNING_KEY_SOURCE/development-signing-key.pem"'
contains "$EXPORT" 'a GPU has ${mib// /} MiB in use'

# --- run -----------------------------------------------------------------------------
contains "$RUN" 'source "$SCRIPT_DIR/hyperflare-workstation.sh"'
contains "$RUN" 'hyperflare_require_workstation "$SCRIPT_DIR" || exit 1'
contains "$RUN" 'hyperflare_require_free_endpoint || exit 1'
contains "$RUN" 'VARIANT="$(v18_resolve_variant "${VARIANT:-v16}")" || exit 2'
contains "$RUN" 'CORE="$(v18_receipt_core "$MODEL" "$PREFILL" <"$CORE_RECEIPT")"'
contains "$RUN" 'CONTAINER="$(v18_variant_container "$VARIANT")"'
contains "$RUN" 'SERVED_MODEL="$(v18_variant_served "$VARIANT")"'
contains "$RUN" 'CHECKPOINT="$(hyperflare_variant_provenance "$VARIANT" "$V18_CHECKPOINT")"'
contains "$RUN" '--label ai.peterstorm.inference.checkpoint="$CHECKPOINT"'
contains "$RUN" '"ai.peterstorm.inference.variant=$VARIANT"'
# One container name serves every PREFILL mode, so the switch accepts a running one
# only when it carries the labels this launch would set (--identity).
contains "$RUN" '--launch | --preflight | --identity) ;;'
contains "$RUN" '"${IDENTITY_LABELS[@]/#/--label=}"'
for script in "$EXPORT" "$RUN" "$SWITCH"; do
  for gone in V18_MODEL V18_CONTAINER V18_SERVED_MODEL; do absent "$script" "$gone"; done
done
contains "$RUN" '--dangerously-approve-key "$V18_SIGNING_KEY_FINGERPRINT"'
contains "$RUN" '--dangerously-accept-publisher local-development'
contains "$RUN" '--gpus 0,1 --host 0.0.0.0 --port 8000'
contains "$RUN" '--served-model-name "$SERVED_MODEL"'
contains "$RUN" '--prefix-cache-memory "$PREFIX_CACHE" --mtp-draft-tokens 5'
contains "$RUN" 'PREFIX_CACHE="${PREFIX_CACHE:-16G}"'
# Upstream has balanced and throughput; interactive (the TTFT guard) is the fork's.
contains "$RUN" 'SCHEDULER="${SCHEDULER:-balanced}"'
contains "$RUN" '  balanced | throughput) ;;'
absent "$RUN" 'interactive)'
# flare doctor's PCIe performance checks are enforced unless bypassed by name,
# and the choice is a label on the container.
contains "$RUN" 'PCIE_PERF_CHECK="${PCIE_PERF_CHECK:-enforce}"'
contains "$RUN" '  enforce) PERF_CHECK_ARGS=() ;;'
contains "$RUN" '  bypass) PERF_CHECK_ARGS=(--bypass-performance-check) ;;'
contains "$RUN" '"ai.peterstorm.inference.pcie-perf-check=$PCIE_PERF_CHECK"'
contains "$RUN" '--api-key-file /run/inference/api-key'
contains "$RUN" '-v "$KEYFILE:/run/inference/api-key:ro"'
contains "$RUN" '--restart no'
contains "$RUN" '--security-opt seccomp=unconfined'
contains "$RUN" '"ai.peterstorm.inference.prefill=$PREFILL"'
contains "$RUN" '"ai.peterstorm.inference.package=$CORE"'
contains "$RUN" '--entrypoint /usr/local/bin/flare'
absent "$RUN" 'VLLM_API_KEY=$VLLM_API_KEY'

# --- switch: v16's transaction, not a copy ---------------------------------------------
contains "$SWITCH" 'source "$SCRIPT_DIR/hyperflare-switch.sh"'
contains "$SWITCH" 'TARGET="$(v18_variant_container "$VARIANT")"'
contains "$SWITCH" 'EXPECTED_MODEL="$(v18_variant_served "$VARIANT")"'
contains "$SWITCH" 'RUN="$SCRIPT_DIR/run-glm53-flash-hyperflare-tp2-v18.sh"'
contains "$SWITCH" 'export VARIANT PREFILL'
contains "$SWITCH" 'flash-hyperflare-tp2-v18-$PROFILE-boot-receipt.txt'
contains "$SWITCH" 'hyperflare_switch_main'
absent "$SWITCH" 'generation_verdict()'
contains "$SWITCH_LIB" 'if ! wait_for_target || ! require_generation || ! require_metrics_bridge'

# --- the glm and uncensored primaries (since 2026-12-08) --------------------------------
for container in "$CONTAINER" "$UNCENSORED_CONTAINER"; do
  # Catalogued, so every switcher quiesces it; the stop-and-export driver's scope covers it.
  grep -Fxq "  $container" "$CATALOG" || fail "the catalog does not list $container"
  [[ "$container" == glm53-flash-hyperflare-tp2-* ]] || fail "$container is outside the export driver's scope"
done
! hyperflare_variant_model v18 >/dev/null 2>&1 || fail "v18 is a runtime profile, not a checkpoint variant"
contains "$SWITCH_PRIMARY" "GLM_CONTAINER=\"$CONTAINER\""
contains "$SWITCH_PRIMARY" "UNCENSORED_CONTAINER=\"$UNCENSORED_CONTAINER\""
contains "$SWITCH_PRIMARY" "glm) echo $SERVED_MODEL ;;"
contains "$SWITCH_PRIMARY" "uncensored) echo $UNCENSORED_SERVED_MODEL ;;"
contains "$SWITCH_PRIMARY" 'GLM_SWITCH="$SCRIPT_DIR/glm53/switch-glm53-hyperflare-tp2-v18.sh"'
# The primary serves the default core with the preflight bypassed (the runbook's "PCIe
# performance preflight"), fixed in switch-primary so nothing inherited can change either.
contains "$SWITCH_PRIMARY" 'HYPERFLARE_PREFILL=pipelined'
contains "$SWITCH_PRIMARY" 'HYPERFLARE_PCIE_PERF_CHECK=bypass'
contains "$SWITCH_PRIMARY" 'PREFILL="$HYPERFLARE_PREFILL" PCIE_PERF_CHECK="$HYPERFLARE_PCIE_PERF_CHECK"'
bash "$ROOT/tests/switch-primary-unit.sh" >/dev/null || fail "switch-primary decision core failed its unit tests"
# Pi's catalog: both ids, the 400K cap (the GLM builds spiral into degenerate reasoning
# toward the engine's 1M) and image input; exactly the six primaries: v16's ids and
# GLM-5.3 full's three ds4-native ids (retired 2026-12-08) are gone.
for id in "$SERVED_MODEL" "$UNCENSORED_SERVED_MODEL"; do
  jq -e --arg id "$id" '
    .providers["desktop-vllm"].models
    | map(select(.id == $id))
    | length == 1 and .[0].contextWindow == 400000 and (.[0].input | index("image") != null)
      and .[0].defaultThinkingLevel == "max"
  ' "$PI_MODELS" >/dev/null || fail "pi/models.json does not carry $id with its 400K context cap, image input and max thinking"
done
jq -e '[.providers["desktop-vllm"].models[].id] | sort == ["deepseek-v4.1-flash-1214-native","deepseek-v4.1-flash-native","deepseek-v4.1-flash-trellismx-tp2","glm-5.3-flash-hyperflare-tp2-v18","glm-5.3-flash-hyperflare-tp2-v18-uncensored","warmind-1017-native"]' \
  "$PI_MODELS" >/dev/null || fail "pi/models.json must list exactly the six primaries"
# The ARTEX bootstrap model follows the glm primary (Pi's /switch keeps its profile in step after).
contains "$ROOT/k8s/argocd-homelab/artex/deployment.yaml" "value: $SERVED_MODEL"

# --- monitoring: the bridge reads only series upstream Helios still exports ------------
contains "$BRIDGE" 'flare_prefill_tokens_total'

# --- the cutover runs from the launcher's snapshot ---------------------------------------
# launch-glm53-export.sh ships the glm53 directory, ../shared and machines/desktop/default.nix
# (what the workstation gate walks up to). The first v18 window's cutover would have died on
# their absence, so nothing in the cutover chain may reach beyond that set.
contains "$GLM/launch-glm53-export.sh" 'shipped=("$rel" "${rel%/*}/shared" "machines/desktop/default.nix")'
contains "$WORKSTATION" 'machines/desktop/default.nix'
for script in "$SWITCH" "$SWITCH_LIB" "$RUN" "$WORKSTATION" "$PINS" "$GLM/hyperflare-variants.sh"; do
  if grep -E 'source "\$SCRIPT_DIR/\.\./' "$script" | grep -qv '\.\./shared/'; then
    fail "${script#"$ROOT"/} sources outside glm53/ and ../shared/, which the launcher's snapshot does not ship"
  fi
done

# --- runbook ---------------------------------------------------------------------------
for fact in "$HFI" "$HFR" "$FI" "$HFI_STALE_LOCK" 'PR #55' 'PR #151' 'rowshard' 'baseline' \
            'V18_ROOT' 'NVMe' 'interactive' 'switch-primary.sh' 'probe-hyperflare-throughput.py' \
            'pipelined' 'EMBEDDING=device' 'V18_RECIPES_PATCHES_DIGEST' 'PCIE_PERF_CHECK=bypass' \
            "rp${V18_RECIPES_PATCHES_DIGEST:0:8}" 'systemctl --user stop reclaw.service' \
            'ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE' \
            'launch-glm53-export.sh' 'START_AFTER_EXPORT' 'CUTOVER_PCIE_PERF_CHECK=bypass' \
            'switch-glm53-hyperflare-tp2-v18.sh'; do
  contains "$RUNBOOK" "$fact"
done

echo "GLM-5.3 v18 Hyperflare TP2 contract: PASS"
