#!/usr/bin/env bash
# DeepSeek-V4.1-Flash-1017 TrellisMX 2.25 bpw on Flare, TP2 across desktop's two RTX
# PRO 6000 Blackwell cards: brandonmusic's prepared gb202 package (signed core,
# 18,990 compiled SM120 kernels, 123 captured graphs) served by the package's own
# prebuilt runner, unmodified. A test profile: switch-ds41-trellismx.sh starts it,
# Pi's catalog does not offer it, and switch-primary.sh refuses to switch while it
# holds the GPUs.
#
#   run-ds41-trellismx.sh --preflight   everything but the GPUs; prints the launch
#   run-ds41-trellismx.sh --identity    the labels a launch would set now
#   run-ds41-trellismx.sh [--launch]    start it at restart=no (the switch promotes it)
#
# What the core fixes (pins.sh, the runbook's "Prepared settings"): 16 slots, a
# 1,048,576-token context, DSpark MTP with 7 drafts, 4,096-token row-sharded prefill,
# vocabulary-parallel sampling, one concurrent image. What this script chooses:
#   EMBEDDING_TABLES  disk (default): the 188.8 GiB Engram tables are read from the
#                     package on NVMe through io_uring. ram needs 320 GiB of host
#                     RAM and is refused on desktop's 96 GB.
#   PREFIX_CACHE      16G (default), whole GiB: warm host memory for prefix
#                     checkpoints. The card's 48G assumes more RAM than desktop has
#                     beside ~22 GiB of disk-table runtime.
#   SCHEDULER         balanced (flare's default) or throughput (the card's benchmarks).
#   PCIE_PERF_CHECK   enforce (default) or bypass. flare refuses PCIe TP2 when the host
#                     fails its checks; desktop fails NVreg_EnablePCIERelaxedOrderingMode=0,
#                     as for GLM v17, which the card asks to set to 1. The choice is a label.
# Kept from GLM v17: the API key as a read-only file, the pinned signing key for
# unattended first use, uid 1000, and the fail-closed workstation gates
# (glm53/hyperflare-workstation.sh).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR/pins.sh"
# shellcheck source=scripts/inference/glm53/hyperflare-workstation.sh
source "$SCRIPT_DIR/../../glm53/hyperflare-workstation.sh"

ROOT="${TRELLISMX_ROOT:-$TRELLISMX_DEFAULT_ROOT}"
PKG="$ROOT/package"
FLARE_HOME="$ROOT/flare-home"
MANIFEST_FILE="$SCRIPT_DIR/package.manifest"
MODE="${1:---launch}"

case "$MODE" in
  --launch | --preflight | --identity) ;;
  *) echo "usage: ${0##*/} [--launch|--preflight|--identity]" >&2; exit 2 ;;
esac
EMBEDDING_TABLES="$(trellismx_resolve_embedding_tables "${EMBEDDING_TABLES:-disk}" \
  "$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)")" || exit 2
PREFIX_CACHE="$(trellismx_resolve_prefix_cache "${PREFIX_CACHE:-16G}")" || exit 2
SCHEDULER="${SCHEDULER:-balanced}"
case "$SCHEDULER" in
  balanced | throughput) ;;
  *) echo "error: SCHEDULER must be balanced (flare's default) or throughput" >&2; exit 2 ;;
esac
PCIE_PERF_CHECK="${PCIE_PERF_CHECK:-enforce}"
PERF_CHECK_ARG="$(trellismx_pcie_perf_check_args "$PCIE_PERF_CHECK")" || exit 2
# flare resolves its state through getpwuid, not $HOME; the image maps only uid 1000's
# home to /flare-home (Dockerfile).
[ "$(id -u)" = 1000 ] || {
  echo "error: run as uid 1000 (the image maps only uid 1000's home to /flare-home)" >&2
  exit 2
}

labels="$(docker image inspect "$TRELLISMX_IMAGE" --format "$(trellismx_image_labels_format)" 2>/dev/null)" || {
  echo "error: image $TRELLISMX_IMAGE is absent; run scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh" >&2
  exit 1
}
mismatch="$(trellismx_image_matches_pins "$labels")" || { echo "error: image $TRELLISMX_IMAGE: $mismatch" >&2; exit 1; }

# The package: verified once by the downloader (the marker), and still all there at
# its pinned sizes now (116 stats, not a re-hash: --verify re-hashes).
[ ! -L "$ROOT" ] && [ ! -L "$PKG" ] || { echo "error: $ROOT and $PKG must not be symbolic links" >&2; exit 1; }
grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete" 2>/dev/null || {
  echo "error: no verified package at $PKG; run scripts/inference/deepseek/ds41-trellismx/download-ds41-trellismx.sh --wait" >&2
  exit 1
}
[ "$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || {
  echo "error: $MANIFEST_FILE does not match TRELLISMX_MANIFEST_SHA256 (pins.sh)" >&2
  exit 1
}
while read -r _sha size relative; do
  [ "$(stat -c %s "$PKG/$relative" 2>/dev/null)" = "$size" ] || {
    echo "error: $PKG/$relative is missing or not $size bytes; re-run the downloader's --verify" >&2
    exit 1
  }
done <"$MANIFEST_FILE"

# What this launch is, as container labels: the switch accepts a running container
# only when it carries every one (hyperflare-switch.sh target_serves_request).
IDENTITY_LABELS=(
  "ai.peterstorm.inference.package=$TRELLISMX_REPO@$TRELLISMX_REVISION"
  "$TRELLISMX_LABEL_RUNNER=$TRELLISMX_RUNNER_SHA256"
  "ai.peterstorm.inference.served-model=$TRELLISMX_SERVED"
  "ai.peterstorm.inference.embedding-tables=$EMBEDDING_TABLES"
  "ai.peterstorm.inference.prefix-cache=$PREFIX_CACHE"
  "ai.peterstorm.inference.scheduler=$SCHEDULER"
  "ai.peterstorm.inference.pcie-perf-check=$PCIE_PERF_CHECK"
)
if [ "$MODE" = --identity ]; then
  printf '%s\n' "${IDENTITY_LABELS[@]}"
  exit 0
fi

# shellcheck disable=SC2054 # "0,1" is flare's single --gpus value, not two elements
FLARE_ARGS=(
  run /models/model.safetensors
  --gpus 0,1 --host 0.0.0.0 --port 8000
  --served-model-name "$TRELLISMX_SERVED"
  --api-key-file /run/inference/api-key
  --embedding-table-storage "$EMBEDDING_TABLES"
  --prefix-cache-memory "$PREFIX_CACHE"
  --scheduler-policy "$SCHEDULER"
  # Unattended first use: the publisher profile verifies the signatures, and the
  # pinned key + namespace grant execution trust, remembered in the trust store.
  --publisher-keys /models/publisher.json
  --trust-store /flare-home/trust.toml
  --dangerously-approve-key "$TRELLISMX_SIGNING_KEY_FINGERPRINT"
  --dangerously-accept-publisher "$TRELLISMX_PUBLISHER"
  ${PERF_CHECK_ARG:+"$PERF_CHECK_ARG"}
)

if [ "$MODE" = --preflight ]; then
  echo "DeepSeek-V4.1-Flash TrellisMX Flare TP2 preflight: PASS (image $TRELLISMX_IMAGE, package $PKG, container $TRELLISMX_CONTAINER)"
  echo "Launch: flare ${FLARE_ARGS[*]}"
  exit 0
fi

hyperflare_require_workstation "$SCRIPT_DIR" || exit 1
inference_remove_container_if_present "$TRELLISMX_CONTAINER"
hyperflare_require_free_endpoint || exit 1
# Checked here, after the switch stopped whatever served before: the disk-table
# runtime and the prefix cache must fit in what the host has free now.
shortfall="$(trellismx_host_memory_shortfall "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" "$PREFIX_CACHE")"
[ "$shortfall" = 0 ] || {
  echo "error: host memory is $shortfall GiB short of ${TRELLISMX_HOST_BASE_GIB} GiB + PREFIX_CACHE $PREFIX_CACHE; lower PREFIX_CACHE or free memory" >&2
  exit 1
}
install -d -m 700 "$FLARE_HOME"

# The key reaches flare as a read-only file mount (--api-key-file), never as an
# argument or environment variable.
inference_prepare_api_key "${VLLM_API_KEY:-}"
KEYFILE="$INFERENCE_DS4_KEYFILE"

docker run -d --init \
  --restart no \
  --stop-timeout 120 \
  --name "$TRELLISMX_CONTAINER" \
  --label ai.peterstorm.inference.profile="$TRELLISMX_CONTAINER" \
  --label ai.peterstorm.inference.engine=hyperflare \
  --label ai.peterstorm.inference.checkpoint="$TRELLISMX_REPO@$TRELLISMX_REVISION" \
  --label ai.peterstorm.inference.parallelism=tp2 \
  --label ai.peterstorm.inference.speculation=dspark-mtp7 \
  "${IDENTITY_LABELS[@]/#/--label=}" \
  --gpus all \
  --network host \
  --ipc host \
  --ulimit memlock=-1 \
  --security-opt seccomp=unconfined \
  --user "$(id -u):$(id -g)" \
  -e HOME=/flare-home \
  -v "$FLARE_HOME:/flare-home" \
  -v "$PKG:/models:ro" \
  -v "$KEYFILE:/run/inference/api-key:ro" \
  "$TRELLISMX_IMAGE" \
  "${FLARE_ARGS[@]}"

printf "Started DeepSeek-V4.1-Flash TrellisMX Flare TP2 profile '%s' (%s tables, prefix cache %s). Follow: docker logs -f %s\n" \
  "$TRELLISMX_CONTAINER" "$EMBEDDING_TABLES" "$PREFIX_CACHE" "$TRELLISMX_CONTAINER"
printf "API key: %s (send as 'Authorization: Bearer <key>')\n" "$KEYFILE"
printf '%s\n' "Served model id: $TRELLISMX_SERVED."
printf '%s\n' 'Metrics: :8000/metrics (raw flare_*) and the model-labelled bridge on :8011.'
