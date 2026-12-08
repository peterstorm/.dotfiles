#!/usr/bin/env bash
# GLM-5.3 v18: GLM-5.3-Flash served by upstream NVIDIA Hyperflare from a core
# exported with hyperflare-recipes PR #55 + FlashInfer PR #151
# (glm53-v18-hyperflare/pins.sh): TP2/DCP2, 8 slots, MTP 5 drafts with adaptive
# verification, images, the 1,048,576-token prepared context, and in
# PREFILL=pipelined (default) PR #55's two-microbatch pipelined prefill.
# PREFILL=baseline serves the head-sharded control core from the same image;
# PREFILL=rowshard serves a full row-sharded core where one could be exported.
# VARIANT picks the checkpoint the core was exported from: v16 (default,
# nvidia/GLM-5.3-Flash-FP4-Local) or uncensored (dealignai's, converted); each
# has its own container and served id (v18_variant_container/_served).
#
# The `glm` and `uncensored` primaries since 2026-12-01: switch-primary.sh starts it
# through switch-glm53-hyperflare-tp2-v18.sh with PREFILL=pipelined and
# PCIE_PERF_CHECK=bypass, and Pi's catalog offers both served ids.
#
# Differences from v16 that are upstream's, not choices made here:
#   - SCHEDULER is balanced (default) or throughput. Upstream has no
#     `interactive` policy: v16's TTFT guard is a fork feature.
#   - The vision tower stays in VRAM: staged vision is a fork feature. The token
#     embedding is in host memory when the core was exported with EMBEDDING=host
#     (the image's local recipes patch, patches/recipes/0001); the receipt says
#     which, and the container carries it as a label. v18's KV room is whatever
#     the planner leaves; the boot receipt records it.
# Kept from v16: PREFIX_CACHE 16G (desktop has 96 GB of RAM), 400 W per GPU, the
# API key as a read-only file, the pinned signing key, and the fail-closed
# workstation gates (hyperflare-workstation.sh).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../shared/inference-profile-catalog.sh"
# shellcheck source=scripts/inference/glm53/glm53-v18-hyperflare/pins.sh
source "$SCRIPT_DIR/glm53-v18-hyperflare/pins.sh"
# shellcheck source=scripts/inference/glm53/hyperflare-workstation.sh
source "$SCRIPT_DIR/hyperflare-workstation.sh"

VARIANT="$(v18_resolve_variant "${VARIANT:-v16}")" || exit 2
PREFILL="$(v18_resolve_prefill "${PREFILL:-pipelined}")" || exit 2
MODEL="$(hyperflare_variant_model "$VARIANT")"
PROFILE="$(v18_profile "$VARIANT" "$PREFILL")"
CONTAINER="$(v18_variant_container "$VARIANT")"
SERVED_MODEL="$(v18_variant_served "$VARIANT")"
CHECKPOINT="$(hyperflare_variant_provenance "$VARIANT" "$V18_CHECKPOINT")"
V18_ROOT="${V18_ROOT:-$V18_DEFAULT_ROOT}"
FLARE_HOME="$V18_ROOT/flare-home"
CORE_RECEIPT="$V18_ROOT/core-$PROFILE.txt"
PREFIX_CACHE="${PREFIX_CACHE:-16G}"
SCHEDULER="${SCHEDULER:-balanced}"
# Upstream flare run refuses PCIe TP>1 unless the host passes `flare doctor`'s
# performance checks. Desktop fails one: NVreg_EnablePCIERelaxedOrderingMode=0
# (2026-11-29). v16 runs with it off too, so `bypass` measures v18's software
# against v16 at the same PCIe settings; enabling relaxed ordering is a host change
# (modprobe option + reboot) and its own A/B. `enforce` is the default; the
# choice is a container label, so a bypassed boot is never mistaken for an enforced one.
PCIE_PERF_CHECK="${PCIE_PERF_CHECK:-enforce}"
MODE="${1:---launch}"

case "$MODE" in
  --launch | --preflight | --identity) ;;
  *) echo "usage: ${0##*/} [--launch|--preflight|--identity]" >&2; exit 2 ;;
esac
case "$SCHEDULER" in
  balanced | throughput) ;;
  *) echo "error: SCHEDULER must be balanced (upstream default) or throughput" >&2; exit 2 ;;
esac
case "$PCIE_PERF_CHECK" in
  enforce) PERF_CHECK_ARGS=() ;;
  bypass) PERF_CHECK_ARGS=(--bypass-performance-check) ;;
  *) echo "error: PCIE_PERF_CHECK must be enforce (default) or bypass" >&2; exit 2 ;;
esac
[[ "$PREFIX_CACHE" =~ ^[1-9][0-9]*G$ ]] || {
  echo "error: PREFIX_CACHE must be whole gibibytes, e.g. 16G" >&2
  exit 2
}
# flare resolves ~/.cache/flare through getpwuid, not $HOME; the image maps
# only uid 1000's home to /flare-home (see the Dockerfile).
[ "$(id -u)" = 1000 ] || {
  echo "error: run as uid 1000 (the image maps only uid 1000's home to /flare-home)" >&2
  exit 2
}

labels="$(docker image inspect "$V18_IMAGE" --format "$(v18_image_labels_format)" 2>/dev/null)" || {
  echo "error: image $V18_IMAGE is absent; run scripts/inference/glm53/build-glm53-flash-hyperflare-tp2-v18-image.sh" >&2
  exit 1
}
mismatch="$(v18_image_matches_pins "$labels")" || { echo "error: image $V18_IMAGE: $mismatch" >&2; exit 1; }

# The core is whatever the last successful export of this mode recorded: parsed
# once, then checked against the store, so a typo or a deleted version fails here.
[ -r "$CORE_RECEIPT" ] || {
  echo "error: no core receipt at $CORE_RECEIPT; run VARIANT=$VARIANT PREFILL=$PREFILL scripts/inference/glm53/export-glm53-flash-hyperflare-tp2-v18.sh" >&2
  exit 1
}
CORE="$(v18_receipt_core "$MODEL" "$PREFILL" <"$CORE_RECEIPT")" || {
  echo "error: $CORE_RECEIPT: $CORE" >&2
  exit 1
}
ENTRY="$(sed -n 's/^entry=//p' "$CORE_RECEIPT")"
# Informational (a label): where the core keeps the token embedding. A receipt from
# before the host-embedding patch has no line, and its core keeps it on the device.
EMBEDDING="$(sed -n 's/^embedding=//p' "$CORE_RECEIPT")"
# Informational too: the recipes patch set the core was exported with, which can be an
# earlier one than the image's (v18_receipt_core says why that still serves).
CORE_PATCHES="$(sed -n 's/^recipes_patches=//p' "$CORE_RECEIPT")"
[[ "$ENTRY" == /flare-home/* && "$(v18_core_of_entry "$ENTRY")" == "$CORE" && -d "$FLARE_HOME${ENTRY#/flare-home}" ]] || {
  echo "error: core $CORE is not in the store at $FLARE_HOME${ENTRY#/flare-home}" >&2
  exit 1
}

# What this launch is, as container labels: the switch accepts a running container
# only when it carries every one (hyperflare-switch.sh target_serves_request).
IDENTITY_LABELS=(
  "ai.peterstorm.inference.variant=$VARIANT"
  "ai.peterstorm.inference.package=$CORE"
  "ai.peterstorm.inference.prefill=$PREFILL"
  "ai.peterstorm.inference.embedding=${EMBEDDING:-device}"
  "ai.peterstorm.inference.core-recipes-patches=${CORE_PATCHES:-none}"
  "$V18_LABEL_RP=$V18_RECIPES_PATCHES_DIGEST"
  "ai.peterstorm.inference.scheduler=$SCHEDULER"
  "ai.peterstorm.inference.prefix-cache=$PREFIX_CACHE"
  "ai.peterstorm.inference.pcie-perf-check=$PCIE_PERF_CHECK"
)
if [ "$MODE" = --identity ]; then
  printf '%s\n' "${IDENTITY_LABELS[@]}"
  exit 0
fi

# shellcheck disable=SC2054 # "0,1" is flare's single --gpus value, not two elements
FLARE_ARGS=(
  run "$CORE" --gpus 0,1 --host 0.0.0.0 --port 8000
  --served-model-name "$SERVED_MODEL"
  --prefix-cache-memory "$PREFIX_CACHE" --mtp-draft-tokens 5
  --scheduler-policy "$SCHEDULER"
  --api-key-file /run/inference/api-key
  # Unattended first use needs explicit trust: v16's local development signing
  # key, which the v18 export seeds into its own state root (pins.sh).
  --dangerously-approve-key "$V18_SIGNING_KEY_FINGERPRINT"
  --dangerously-accept-publisher local-development
  ${PERF_CHECK_ARGS[@]+"${PERF_CHECK_ARGS[@]}"}
)

if [ "$MODE" = --preflight ]; then
  echo "GLM-5.3 v18 ($PROFILE) Hyperflare TP2 preflight: PASS (image $V18_IMAGE, core $CORE, container $CONTAINER)"
  echo "Launch: flare ${FLARE_ARGS[*]}"
  exit 0
fi

hyperflare_require_workstation "$SCRIPT_DIR" || exit 1
inference_remove_container_if_present "$CONTAINER"
hyperflare_require_free_endpoint || exit 1

# The key reaches flare as a read-only file mount (--api-key-file), never as
# an argument or environment variable.
inference_prepare_api_key "${VLLM_API_KEY:-}"
KEYFILE="$INFERENCE_GLM_KEYFILE"

docker run -d --init \
  --restart no \
  --stop-timeout 120 \
  --name "$CONTAINER" \
  --label ai.peterstorm.inference.profile="$CONTAINER" \
  --label ai.peterstorm.inference.engine=hyperflare \
  --label "$V18_LABEL_HFI=$V18_HYPERFLARE_INFERENCE_COMMIT" \
  --label "$V18_LABEL_HFR=$V18_RECIPES_COMMIT" \
  --label "$V18_LABEL_FI=$V18_FLASHINFER_COMMIT" \
  --label ai.peterstorm.inference.checkpoint="$CHECKPOINT" \
  --label ai.peterstorm.inference.parallelism=tp2-dcp2 \
  --label ai.peterstorm.inference.speculation=mtp5-adaptive \
  "${IDENTITY_LABELS[@]/#/--label=}" \
  --gpus all \
  --network host \
  --ipc host \
  --ulimit memlock=-1 \
  --ulimit stack=67108864:67108864 \
  --security-opt seccomp=unconfined \
  --user "$(id -u):$(id -g)" \
  -e HOME=/flare-home \
  -v "$FLARE_HOME:/flare-home" \
  -v "$KEYFILE:/run/inference/api-key:ro" \
  -w /opt/hyperflare-recipes \
  --entrypoint /usr/local/bin/flare \
  "$V18_IMAGE" \
  "${FLARE_ARGS[@]}"

printf "Started Hyperflare GLM-5.3 v18 TP2 profile '%s' (%s, %s prefill). Follow: docker logs -f %s\n" \
  "$CONTAINER" "$CORE" "$PREFILL" "$CONTAINER"
printf "API key: %s (send as 'Authorization: Bearer <key>')\n" "$KEYFILE"
printf '%s\n' "Served model id: $SERVED_MODEL."
printf '%s\n' 'Metrics: :8000/metrics (raw flare_*) and the model-labelled bridge on :8011.'
