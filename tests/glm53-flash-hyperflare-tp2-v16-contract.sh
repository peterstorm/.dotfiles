#!/usr/bin/env bash
# Static release contract for the GLM-5.3 v16 Hyperflare TP2 profile.
#
# v16 serves nvidia/GLM-5.3-Flash-FP4-Local through NVIDIA Hyperflare (the
# AzallazA fork at hyperflare-glm-20261112) as the recipe's TP2/DCP2 package.
# The uncensored variant serves dealignai's UNCENSORED build converted into
# v16's storage formats, through the same launchers (VARIANT), as the
# uncensored primary. The cyber-hybrid variants were retired on 2026-11-15.
# The contract proves, without Docker or a GPU, that the build/download/
# export/run/switch scripts agree on every pin (fork commit, checkpoint
# revision, image tag, package naming, served id), that every name derives from
# the one variant table, that the vendored recipe
# scripts are byte-identical to upstream's, that the monitoring bridge and
# the Pi catalog carry the profiles, and that the runbook records the
# decisions that differ from the recipe's test system.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GLM="$ROOT/scripts/inference/glm53"
OVERLAY="$GLM/glm53-v16-hyperflare"
DOCKERFILE="$OVERLAY/Dockerfile"
BUILD="$GLM/build-glm53-flash-hyperflare-tp2-v16-image.sh"
DL="$GLM/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh"
EXPORT="$GLM/export-glm53-flash-hyperflare-tp2-v16.sh"
RUN="$GLM/run-glm53-flash-hyperflare-tp2-v16.sh"
SWITCH="$GLM/switch-glm53-hyperflare-tp2-v16.sh"
VARIANTS="$GLM/hyperflare-variants.sh"
# Shared with the v17 test profile: the switch transaction and the workstation gates.
SWITCH_LIB="$GLM/hyperflare-switch.sh"
WORKSTATION="$GLM/hyperflare-workstation.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
PI_MODELS="$ROOT/pi/models.json"
RUNBOOK="$ROOT/scripts/inference/runbooks/glm53-flash-hyperflare-tp2-v16-runbook-2026-11-13.md"
DESKTOP="$ROOT/machines/desktop/default.nix"

FORK_COMMIT="ac9136b02c7c523f12d6e628e9d94f41006312ea"
# The fork image plus FlashInfer #113 (the GLM DCP decode-pool negative-slot fix),
# 2026-11-29. The tag names the fix so no script can pick up the image without it.
IMAGE="peterstorm/glm53-hyperflare:ac9136b-fi113-cu131"
FI113_PATCH="$OVERLAY/flashinfer-patches/0001-flashinfer-113-glm-pool-negative-slot.patch"
REPO="nvidia/GLM-5.3-Flash-FP4-Local"
REVISION="76348ddb2be2e35e39ecfc00e75dc07703f4f3d5"
SERVED_MODEL="glm-5.3-flash-hyperflare-tp2-v16"
CONTAINER="glm53-flash-hyperflare-tp2-v16"
UNCENSORED_SERVED_MODEL="glm-5.3-flash-hyperflare-tp2-uncensored"
UNCENSORED_CONTAINER="glm53-flash-hyperflare-tp2-uncensored"
# git blob ids of the recipe folder's files at recipe commit 9a57f78e.
EXPORT_BLOB="f2bcc006e3b63c0add107396bfe8f85f4832e502"
SERVE_BLOB="a7fa2172a9e327070db43444c1d2094aef143315"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }
absent() { ! grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} must not contain: $2"; }

for file in "$DOCKERFILE" "$BUILD" "$DL" "$EXPORT" "$RUN" "$SWITCH" "$VARIANTS" "$RUNBOOK"; do
  [ -f "$file" ] || fail "missing ${file#"$ROOT"/}"
done
for script in "$BUILD" "$DL" "$EXPORT" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script"
done
bash -n "$VARIANTS"
for lib in "$SWITCH_LIB" "$WORKSTATION"; do
  [ -f "$lib" ] || fail "missing ${lib#"$ROOT"/}"
  bash -n "$lib"
done
contains "$SWITCH" 'source "$SCRIPT_DIR/hyperflare-switch.sh"'
contains "$SWITCH" 'hyperflare_switch_main'
contains "$RUN" 'source "$SCRIPT_DIR/hyperflare-workstation.sh"'
contains "$RUN" 'hyperflare_require_workstation "$SCRIPT_DIR" || exit 1'
contains "$RUN" 'hyperflare_require_free_endpoint || exit 1'

# One variant table is the source of every name. v16's are the strings this contract has
# always pinned; uncensored's are what switch-primary.sh, Pi's catalog and the vault carry.
# No launcher keeps its own copy, and none takes a checkpoint directory beside the variant
# (a free MODEL next to VARIANT could name a checkpoint the receipt does not).
# shellcheck source=scripts/inference/glm53/hyperflare-variants.sh
source "$VARIANTS"
[ "$(hyperflare_variant_model v16)" = glm53-fp4-local ] || fail "v16 must export the glm53-fp4-local checkpoint"
[ "$(hyperflare_variant_container v16)" = "$CONTAINER" ] || fail "v16's container drifted from $CONTAINER"
[ "$(hyperflare_variant_served v16)" = "$SERVED_MODEL" ] || fail "v16's served id drifted from $SERVED_MODEL"
[ "$(hyperflare_variant_model uncensored)" = glm53-uncensored ] || fail "uncensored must export the glm53-uncensored checkpoint"
[ "$(hyperflare_variant_container uncensored)" = "$UNCENSORED_CONTAINER" ] || fail "the uncensored primary's container drifted from $UNCENSORED_CONTAINER"
[ "$(hyperflare_variant_served uncensored)" = "$UNCENSORED_SERVED_MODEL" ] || fail "the uncensored primary's served id drifted from $UNCENSORED_SERVED_MODEL"
# The cyber-hybrid variants were retired on 2026-11-15 (hyperflare-variants-unit pins them
# unknown); their containers left the catalog too.
absent "$CATALOG" 'glm53-flash-hyperflare-tp2-cyber-hybrid'
# A built checkpoint is exported only with the receipt its builder wrote (the variant table names it).
contains "$EXPORT" 'if BUILD_RECEIPT="$(hyperflare_variant_build_receipt "$VARIANT")"; then'
absent "$EXPORT" 'hybrid-receipt.json'
for script in "$EXPORT" "$RUN" "$SWITCH"; do
  contains "$script" 'source "$SCRIPT_DIR/hyperflare-variants.sh"'
  contains "$script" 'VARIANT="${VARIANT:-v16}"'
done
for script in "$EXPORT" "$RUN"; do
  contains "$script" 'MODEL="$(hyperflare_resolve_model "$VARIANT")" || exit 2'
  absent "$script" 'MODEL="${MODEL:-'
done
contains "$SWITCH" 'hyperflare_resolve_model "$VARIANT" >/dev/null || exit 2'
contains "$SWITCH" 'export VARIANT'

# Vendored recipe scripts are upstream's bytes.
[ "$(git -C "$ROOT" hash-object "$OVERLAY/export-glm-tp2.sh")" = "$EXPORT_BLOB" ] ||
  fail "vendored export-glm-tp2.sh drifted from recipe blob $EXPORT_BLOB"
[ "$(git -C "$ROOT" hash-object "$OVERLAY/serve-glm-tp2.sh")" = "$SERVE_BLOB" ] ||
  fail "vendored serve-glm-tp2.sh drifted from recipe blob $SERVE_BLOB"
contains "$EXPORT" "RECIPE_EXPORT_BLOB=\"$EXPORT_BLOB\""

# One fork commit, one image tag, everywhere.
contains "$DOCKERFILE" "ARG FORK_COMMIT=$FORK_COMMIT"
contains "$DOCKERFILE" 'ARG FORK_TAG=hyperflare-glm-20261112'
contains "$DOCKERFILE" 'test "$(git rev-parse HEAD)" = "$FORK_COMMIT"'
contains "$DOCKERFILE" 'uv sync --locked --extra prepare --extra test'
contains "$DOCKERFILE" 'cargo build --locked --release --manifest-path flare-cli/Cargo.toml'
contains "$DOCKERFILE" 'for p in tp3-patches/*.patch'
contains "$DOCKERFILE" 'tp3-tools/make-b12x-overlay.sh'
contains "$DOCKERFILE" 'ai.peterstorm.inference.hyperflare-commit=$FORK_COMMIT'
# FlashInfer #113 and only it: the kernel half of 482f29a8, applied after the fork's
# tp3-patches and before the overlay is built from the patched copy, and proven
# present in the overlay tree flare loads. The tag and a label name it.
[ -f "$FI113_PATCH" ] || fail "missing ${FI113_PATCH#"$ROOT"/}"
[ "$(find "$OVERLAY/flashinfer-patches" -name '*.patch' | wc -l)" = 1 ] || fail "v16 carries exactly one FlashInfer fix (#113)"
contains "$FI113_PATCH" '482f29a8'
contains "$FI113_PATCH" '+        write_pool = (cache_location >= 0) & (state_slot >= 0)'
absent "$FI113_PATCH" '+++ b/tests/'
contains "$DOCKERFILE" 'COPY flashinfer-patches/ /tmp/flashinfer-patches/'
contains "$DOCKERFILE" 'for p in /tmp/flashinfer-patches/*.patch; do patch -p1 --forward -d "$SP" < "$p"; done'
contains "$DOCKERFILE" 'grep -Fq "Validate the slot before converting it" /opt/flare/.b12x-overlay/b12x_tree/attention/dsa_indexer/_glm_pool_kernels.py'
contains "$DOCKERFILE" 'ai.peterstorm.inference.flashinfer-fixes=fi113'
contains "$BUILD" 'FLASHINFER_FIXES="fi113"'
# The kernel is compiled into the package: the image's label is checked at export
# and serve, the receipt records the fixes, and a package exported without them
# (every package before 2026-11-29) is refused rather than served.
for script in "$EXPORT" "$RUN"; do
  contains "$script" 'FLASHINFER_FIXES="fi113"'
  contains "$script" '[ "$fixes" = "$FLASHINFER_FIXES" ]'
done
contains "$EXPORT" 'flashinfer_fixes=%s'
contains "$RUN" 'PACKAGE_FIXES="$(sed -n '"'"'s/^flashinfer_fixes=//p'"'"' "$PACKAGE_RECEIPT")"'
contains "$RUN" '[ "$PACKAGE_FIXES" = "$FLASHINFER_FIXES" ]'
contains "$RUN" '"ai.peterstorm.inference.flashinfer-fixes=$FLASHINFER_FIXES"'
# What a launch is lives in one array: the container's labels and the --identity the
# switch compares a running container with, so a re-exported package or another
# scheduler replaces the running one instead of being accepted by name.
contains "$RUN" '"ai.peterstorm.inference.package=$PACKAGE"'
contains "$RUN" '"ai.peterstorm.inference.scheduler=$SCHEDULER"'
contains "$RUN" '--launch | --preflight | --identity) ;;'
contains "$SWITCH_LIB" 'want="$("$RUN" --identity)"'
contains "$SWITCH_LIB" 'target_serves_request || serves=$?'
# The checkpoints live on the second NVMe since 2026-11-29 (rpool keeps the store):
# the downloader and the export default to that root, one value in the variant table.
[ "$HYPERFLARE_CHECKPOINT_ROOT" = /models/nvme2/glm53-hyperflare ] || fail "the checkpoint root must be the second NVMe's"
contains "$EXPORT" 'CKPT_ROOT="${CKPT_ROOT:-$HYPERFLARE_CHECKPOINT_ROOT}"'
contains "$DL" 'ROOT_HOST="${ROOT_HOST:-$HYPERFLARE_CHECKPOINT_ROOT}"'
contains "$DL" 'source "$SCRIPT_DIR/hyperflare-variants.sh"'
contains "$EXPORT" 'CKPT_HOST="$CKPT_ROOT/$MODEL"'
# A failed export reaches its named error: errexit would end the script at the
# pipeline before a status read after it.
contains "$EXPORT" '| tee "$LOG" || status=$?'
absent "$EXPORT" 'PIPESTATUS'
contains "$EXPORT" 'ROOT_HOST="$CKPT_ROOT" "$SCRIPT_DIR/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh" --verify'
contains "$RUNBOOK" 'CKPT_ROOT=/models/nvme2/glm53-hyperflare'
contains "$RUNBOOK" '## FlashInfer #113: the decode-pool negative-slot fix (2026-11-29)'
contains "$RUNBOOK" "$IMAGE"
grep -Eq '^FROM nvidia/cuda:13\.1\.1-devel-ubuntu24\.04@sha256:[0-9a-f]{64}$' "$DOCKERFILE" ||
  fail "CUDA base image is not digest-pinned 13.1.1-devel"
grep -Eq '^FROM ghcr\.io/astral-sh/uv:0\.11\.29@sha256:[0-9a-f]{64} AS uv$' "$DOCKERFILE" ||
  fail "uv image is not digest-pinned 0.11.29"
# The Rust installer is a versioned, checksummed artifact, never a piped script.
contains "$DOCKERFILE" 'ARG RUSTUP_VERSION=1.29.3'
grep -Eq '^ARG RUSTUP_INIT_SHA256=[0-9a-f]{64}$' "$DOCKERFILE" || fail "rustup-init is not sha256-pinned"
contains "$DOCKERFILE" 'https://static.rust-lang.org/rustup/archive/$RUSTUP_VERSION/x86_64-unknown-linux-gnu/rustup-init'
contains "$DOCKERFILE" 'echo "$RUSTUP_INIT_SHA256  /tmp/rustup-init" | sha256sum -c -'
absent "$DOCKERFILE" 'sh.rustup.rs'
for script in "$BUILD" "$EXPORT" "$RUN"; do
  contains "$script" "IMAGE=\"$IMAGE\""
  contains "$script" "HYPERFLARE_COMMIT=\"$FORK_COMMIT\""
done

# Checkpoint: pinned revision, directory named for the model, verified gate.
contains "$DL" "REPO=\"$REPO\""
contains "$DL" "REV=\"$REVISION\""
contains "$DL" 'CKPT_HOST="$ROOT_HOST/glm53-fp4-local"'
contains "$DL" 'EXPECTED_SHARDS=40'
contains "$DL" 'HF_HUB_DISABLE_XET=1'
contains "$DL" '--memory "$MEMORY_CAP"'
grep -Eq '^IMAGE="python@sha256:[0-9a-f]{64}"$' "$DL" || fail "download image is not digest-pinned"
contains "$EXPORT" 'download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh" --verify'
contains "$EXPORT" '-v "$CKPT_HOST:/ckpt/$MODEL:ro"'
contains "$EXPORT" '--ulimit memlock=-1'
# flare (Rust) finds its store via getpwuid, the exporter (Python) via $HOME:
# uid 1000's passwd home must be the mounted /flare-home, and only uid 1000 runs.
contains "$DOCKERFILE" 'usermod -d /flare-home ubuntu'
contains "$EXPORT" '[ "$(id -u)" = 1000 ]'
contains "$RUN" '[ "$(id -u)" = 1000 ]'
contains "$RUN" '.cache/flare/cores/models/'
# Trust is pinned to the export's own key, never a wildcard.
contains "$RUN" 'SIGNING_KEY_FINGERPRINT="f2bca6f9fd072391b10fc6fbd7c2cafd2e0e518fde57e0b05f2d48a22ef1e052"'
contains "$RUN" '--dangerously-approve-key "$SIGNING_KEY_FINGERPRINT"'
contains "$RUN" '--dangerously-accept-publisher local-development'
contains "$RUNBOOK" 'f2bca6f9'
# b12x's io_uring weight loader: headers in the image, syscalls allowed.
contains "$EXPORT" '--security-opt seccomp=unconfined'
contains "$RUN" '--security-opt seccomp=unconfined'
contains "$DOCKERFILE" 'liburing-dev ninja-build'
contains "$RUN" "CHECKPOINT=\"$REPO@$REVISION\""
# A tune names its donor next to the base, in the container's checkpoint label.
contains "$RUN" 'CHECKPOINT_LABEL="$(hyperflare_variant_provenance "$VARIANT" "$CHECKPOINT")"'
contains "$RUN" '--label ai.peterstorm.inference.checkpoint="$CHECKPOINT_LABEL"'
contains "$RUN" '--label ai.peterstorm.inference.profile="$NAME"'

# Package: produced by the export receipt, consumed by name@version only.
contains "$EXPORT" 'PACKAGE_RECEIPT="$ROOT_HOST/package-$VARIANT.txt"'
contains "$RUN" 'PACKAGE_RECEIPT="$ROOT_HOST/package-$VARIANT.txt"'
contains "$RUN" '^"$MODEL"@gb202-tp2-[0-9]+$'

# Serve flags: the recipe's TP2 serve plus our port/host/id/key.
contains "$RUN" 'SERVED_MODEL="$(hyperflare_variant_served "$VARIANT")"'
contains "$RUN" 'NAME="$(hyperflare_variant_container "$VARIANT")"'
contains "$RUN" '--gpus 0,1 --host 0.0.0.0 --port 8000'
contains "$RUN" '--prefix-cache-memory "$PREFIX_CACHE" --mtp-draft-tokens 5'
contains "$RUN" '--scheduler-policy "$SCHEDULER"'
contains "$RUN" 'PREFIX_CACHE="${PREFIX_CACHE:-16G}"'
contains "$RUN" 'SCHEDULER="${SCHEDULER:-interactive}"'
contains "$RUN" '--api-key-file /run/inference/api-key'
contains "$RUN" '-v "$KEYFILE:/run/inference/api-key:ro"'
contains "$RUN" '--restart no'
contains "$RUN" '--ulimit memlock=-1'
contains "$WORKSTATION" 'gpuPowerLimitWatts'
contains "$WORKSTATION" 'comfyui.service is active'
absent "$RUN" 'VLLM_API_KEY=$VLLM_API_KEY'

# Switcher: transactional, runtime-neutral idle gate, bridge is acceptance.
contains "$SWITCH" 'TARGET="$(hyperflare_variant_container "$VARIANT")"'
contains "$SWITCH" 'EXPECTED_MODEL="$(hyperflare_variant_served "$VARIANT")"'
contains "$CATALOG" 'http://127.0.0.1:8010/metrics'
contains "$CATALOG" 'http://127.0.0.1:8011/metrics'
contains "$SWITCH_LIB" 'inference_require_idle_endpoint'
contains "$SWITCH_LIB" 'require_metrics_bridge'
# Acceptance decodes a token: health, /v1/models and the bridge all answer for a
# package whose every request fails (2026-11-15, the first cyber-hybrid-bf16).
contains "$SWITCH_LIB" 'if ! wait_for_target || ! require_generation || ! require_metrics_bridge'
contains "$SWITCH_LIB" 'promote_restart_policy'
contains "$SWITCH_LIB" 'restore_profiles "${previous[@]}"'
contains "$CATALOG" "  $CONTAINER"
contains "$CATALOG" "  $UNCENSORED_CONTAINER"

# Monitoring and client catalog.
contains "$DESKTOP" 'systemd.services.hyperflare-metrics'
jq -e --arg id "$SERVED_MODEL" '
  .providers["desktop-vllm"].models
  | map(select(.id == $id))
  | length == 1 and .[0].contextWindow == 400000 and (.[0].input | index("image") != null)
' "$PI_MODELS" >/dev/null || fail "pi/models.json does not carry $SERVED_MODEL with its 400K context cap and image input"
jq -e --arg id "$UNCENSORED_SERVED_MODEL" '
  .providers["desktop-vllm"].models
  | map(select(.id == $id))
  | length == 1 and .[0].contextWindow == 400000 and (.[0].input | index("image") != null)
' "$PI_MODELS" >/dev/null || fail "pi/models.json does not carry $UNCENSORED_SERVED_MODEL with its 400K context cap and image input"

# Runbook records the decisions that differ from the recipe's test system.
contains "$RUNBOOK" "$FORK_COMMIT"
contains "$RUNBOOK" "$REVISION"
contains "$RUNBOOK" 'PREFIX_CACHE'
contains "$RUNBOOK" '400 W'
contains "$RUNBOOK" 'TP2'
contains "$RUNBOOK" 'ds41-1017-maya-exl35'
contains "$RUNBOOK" 'switch-primary.sh'
contains "$RUNBOOK" 'Variant: uncensored'
contains "$RUNBOOK" 'hyperflare-variants.sh'

# The primaries switch: its pure decision core, and the catalog it serves.
bash "$ROOT/tests/switch-primary-unit.sh" >/dev/null || fail "switch-primary decision core failed its unit tests"
bash "$ROOT/tests/inference-idle-gate-unit.sh" >/dev/null || fail "the shared idle gate failed its unit tests"
bash "$ROOT/tests/switch-glm53-hyperflare-receipt-unit.sh" >/dev/null || fail "v16 boot receipt failed its unit tests"
bash "$ROOT/tests/hyperflare-variants-unit.sh" >/dev/null || fail "the Hyperflare variant table failed its unit tests"
# Exports run detached from a committed snapshot, with preflight before any stop.
[ -x "$GLM/launch-glm53-export.sh" ] || fail "scripts/inference/glm53/launch-glm53-export.sh is not executable"
bash "$ROOT/tests/glm53-stop-and-export-unit.sh" >/dev/null || fail "the stop-and-export driver failed its unit tests"
bash "$ROOT/tests/glm53-launch-export-unit.sh" >/dev/null || fail "the export launcher failed its unit tests"
contains "$RUNBOOK" 'launch-glm53-export.sh'
contains "$ROOT/scripts/inference/switch-primary.sh" "GLM_CONTAINER=\"$CONTAINER\""
contains "$ROOT/scripts/inference/switch-primary.sh" "UNCENSORED_CONTAINER=\"$UNCENSORED_CONTAINER\""
contains "$ROOT/scripts/inference/switch-primary.sh" "uncensored) echo $UNCENSORED_SERVED_MODEL ;;"
contains "$ROOT/scripts/inference/switch-primary.sh" 'VARIANT="$(variant_of_primary "$1")" "$GLM_SWITCH" start'
jq -e '[.providers["desktop-vllm"].models[].id] | sort == ["deepseek-v4.1-flash-native","glm-5.3-cyber-native","glm-5.3-flash-hyperflare-tp2-uncensored","glm-5.3-flash-hyperflare-tp2-v16","glm-5.3-native","glm-5.3-uncensored-native","warmind-1017-native"]' \
  "$PI_MODELS" >/dev/null || fail "pi/models.json must list exactly the seven primaries"
jq -e '.defaultProvider == "desktop-vllm" and .defaultModel == "warmind-1017-native"' "$ROOT/pi/settings.json" >/dev/null ||
  fail "pi's default model must be a primary (warmind-1017-native)"

# Thinking defaults to max everywhere a default is set (2026-11-14): Pi's global
# default, every primary's catalog default, a cloud parent's served children, and
# the ds41 engine's own default for requests that name no effort.
jq -e '.defaultThinkingLevel == "max"' "$ROOT/pi/settings.json" >/dev/null ||
  fail "pi's global defaultThinkingLevel must be max"
jq -e '[.providers["desktop-vllm"].models[].defaultThinkingLevel] | length == 7 and all(. == "max")' \
  "$PI_MODELS" >/dev/null || fail "every primary must default to max thinking"
jq -e '.targets["served-max"] == {"served": "desktop-vllm", "thinkingLevel": "max"}
  and any(.rules[]; .when.parentClass == "cloud" and .use.target == "served-max")' \
  "$ROOT/pi/model-routing.json" >/dev/null || fail "a cloud parent's served children must run at max"
contains "$ROOT/scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh" 'reasoning_effort: "max",'

# The warmind primary serves WARMIND-1017 v1.1 (orth4c, 2026-11-16); v1.0 stays launchable as its
# rollback under the same served name; any other WEIGHTS is refused before any I/O.
DS41_RUN="$ROOT/scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh"
# One WEIGHTS arm of the launcher's case: the lines from "  LABEL)" through its ";;".
ds41_arm() { sed -n "/^  $1)\$/,/^    ;;\$/p" "$DS41_RUN"; }
contains "$DS41_RUN" 'WEIGHTS="${WEIGHTS:-warmind}"'
[ "$(ds41_arm warmind)" = '  warmind)
    BACKBONE="$NATIVE/warmind-v1.1/backbone.safetensors"
    BACKBONE_SOURCE="jcartu/WARMIND-1017@a6382f222da49b7109586eecbe1e53a10a4e0637"
    SERVED_MODEL="warmind-1017-native"
    ;;' ] || fail "WEIGHTS=warmind must serve WARMIND-1017 v1.1 (a6382f22) as warmind-1017-native"
[ "$(ds41_arm warmind-v1.0)" = '  warmind-v1.0)
    BACKBONE="$NATIVE/warmind/backbone.safetensors"
    BACKBONE_SOURCE="jcartu/WARMIND-1017@4fbce6300b1e579f608b28ad3325c88008ea4bd4"
    SERVED_MODEL="warmind-1017-native"
    ;;' ] || fail "WEIGHTS=warmind-v1.0 must stay the v1.0 (4fbce630) rollback under warmind-1017-native"
weights_rc=0
WEIGHTS=bogus bash "$DS41_RUN" --preflight >/dev/null 2>&1 || weights_rc=$?
[ "$weights_rc" -eq 2 ] || fail "run-ds41-1017-native.sh must refuse an unknown WEIGHTS with exit 2 (got $weights_rc)"

echo "GLM-5.3 v16 Hyperflare TP2 contract: PASS"
