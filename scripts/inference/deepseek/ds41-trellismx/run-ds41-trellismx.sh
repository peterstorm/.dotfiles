#!/usr/bin/env bash
# Serve a prepared, signed Flare core on desktop: the one launcher behind every Flare profile.
# select-pins.sh chooses the package (TRELLISMX_PROFILE, set by each profile's own wrapper):
# DeepSeek-V4.1-Flash-1017 (the default, retired), 1214's TrellisMX (`deepseek`), the WARMIND-1214
# DUO (`duo`/`duo-warmind`), all TP2 across both RTX PRO 6000 Blackwell cards, and on one card the
# NemoChonk Nano DUO (`nano`/`nano-warmind`) and the Muse Glimmer DUO
# (`glimmer`/`glimmer-warmind`). switch-primary.sh starts them through
# switch-ds41-trellismx.sh at these defaults (every knob below cleared) with PCIE_PERF_CHECK=bypass.
#
#   run-ds41-trellismx.sh --preflight   all that can be known while another profile serves: the image,
#                                       the package, ComfyUI off the cards; prints the launch
#   run-ds41-trellismx.sh --identity    the labels a launch would set now
#   run-ds41-trellismx.sh [--launch]    start it at restart=no (the switch promotes it)
#
# What the core fixes (`flare inspect`, each runbook's Pins): its slots, context and prefill chunks.
# The cards it runs on (TRELLISMX_GPUS) and its card's serving settings (TRELLISMX_CARD_ARGS)
# are fixed in its pins.sh. What this script chooses:
#   MAX_CONCURRENCY   the pins' TRELLISMX_DEFAULT_CONCURRENCY by default (8 here and for
#                     1214 and its DUO, 16 for Nano and Glimmer), 1 to the core's
#                     TRELLISMX_CORE_SLOTS: requests decoded at once. The KV cache is what
#                     GPU memory the serving slots leave, so 8 slots hold more KV than 16
#                     (runbook: Measured on desktop).
#   EMBEDDING_TABLES  disk (default): the 188.8 GiB Engram tables are read from the
#                     package on NVMe through io_uring. ram needs 320 GiB of host
#                     RAM and is refused on desktop's 96 GB. none, and only none, for a
#                     model without them (Nano, Glimmer).
#   ROW_CACHE         32G (default; 0G without tables), whole GiB: host RAM for Engram rows
#                     read from disk (flare's --embedding-table-cache-size, 4G there). The
#                     card's disk example uses 112G, which desktop's 96 GB cannot hold
#                     beside the prefix cache; how much decode 32G costs is measured on
#                     desktop (runbook: Open questions).
#   PREFIX_CACHE      16G (default), whole GiB: warm host memory for prefix
#                     checkpoints. The card's 32G assumes more RAM than desktop has.
#   SCHEDULER         balanced (flare's default and the card's) or throughput.
#   PCIE_PERF_CHECK   enforce (default) or bypass. flare refuses PCIe TP2 when the host
#                     fails its checks; desktop fails NVreg_EnablePCIERelaxedOrderingMode=0,
#                     which the card asks to set to 1. The choice is a label.
# The API key is a read-only file, the signing key is pinned for unattended first use, the
# container runs as uid 1000, and the workstation gates fail closed
# (shared/hyperflare-workstation.sh). --no-advertise, since a non-loopback --host is otherwise
# announced over mDNS.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# The package's pins, by TRELLISMX_PROFILE.
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/select-pins.sh
source "$SCRIPT_DIR/select-pins.sh"
# shellcheck source=scripts/inference/shared/hyperflare-workstation.sh
source "$SCRIPT_DIR/../../shared/hyperflare-workstation.sh"

ROOT="${TRELLISMX_ROOT:-$TRELLISMX_DEFAULT_ROOT}"
PKG="$ROOT/package"
FLARE_HOME="$ROOT/flare-home"
MANIFEST_FILE="$TRELLISMX_PINS_DIR/package.manifest"
MODE="${1:---launch}"

case "$MODE" in
  --launch | --preflight | --identity) ;;
  *) echo "usage: ${0##*/} [--launch|--preflight|--identity]" >&2; exit 2 ;;
esac
EMBEDDING_TABLES="$(trellismx_resolve_embedding_tables "${EMBEDDING_TABLES:-$TRELLISMX_DEFAULT_TABLES}" \
  "$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)")" || exit 2
ROW_CACHE="$(trellismx_resolve_gib ROW_CACHE "${ROW_CACHE:-$(trellismx_default_row_cache "$EMBEDDING_TABLES")}")" || exit 2
table_args="$(trellismx_embedding_table_args "$EMBEDDING_TABLES" "$ROW_CACHE")" || exit 2
TABLE_ARGS=()
[ -z "$table_args" ] || mapfile -t TABLE_ARGS <<<"$table_args"
TP_WIDTH="$(trellismx_tp_width "$TRELLISMX_GPUS")" || exit 2
PREFIX_CACHE="$(trellismx_resolve_gib PREFIX_CACHE "${PREFIX_CACHE:-16G}")" || exit 2
MAX_CONCURRENCY="$(trellismx_resolve_concurrency "${MAX_CONCURRENCY:-$TRELLISMX_DEFAULT_CONCURRENCY}")" || exit 2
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
  echo "error: image $TRELLISMX_IMAGE is absent; run TRELLISMX_PROFILE=$TRELLISMX_PROFILE scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh" >&2
  exit 1
}
mismatch="$(trellismx_image_matches_pins "$labels")" || { echo "error: image $TRELLISMX_IMAGE: $mismatch" >&2; exit 1; }

# The package: verified once by the downloader (the marker), and still all there at
# its pinned sizes now (one stat a file, not a re-hash: --verify re-hashes).
[ ! -L "$ROOT" ] && [ ! -L "$PKG" ] || { echo "error: $ROOT and $PKG must not be symbolic links" >&2; exit 1; }
grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete" 2>/dev/null || {
  echo "error: no verified $TRELLISMX_REPO@$TRELLISMX_REVISION at $PKG; run the downloader in $TRELLISMX_PINS_DIR with --wait" >&2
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
  "ai.peterstorm.inference.deployment=$TRELLISMX_DEPLOYMENT"
  "$TRELLISMX_LABEL_FLARE_IMAGE=$TRELLISMX_FLARE_IMAGE"
  "ai.peterstorm.inference.served-model=$TRELLISMX_SERVED"
  "ai.peterstorm.inference.embedding-tables=$EMBEDDING_TABLES"
  "ai.peterstorm.inference.row-cache=$ROW_CACHE"
  "ai.peterstorm.inference.prefix-cache=$PREFIX_CACHE"
  "ai.peterstorm.inference.max-concurrency=$MAX_CONCURRENCY"
  "ai.peterstorm.inference.scheduler=$SCHEDULER"
  "ai.peterstorm.inference.pcie-perf-check=$PCIE_PERF_CHECK"
)
if [ "$MODE" = --identity ]; then
  printf '%s\n' "${IDENTITY_LABELS[@]}"
  exit 0
fi

FLARE_ARGS=(
  run /models/model.safetensors
  --deployment "$TRELLISMX_DEPLOYMENT"
  --gpus "$TRELLISMX_GPUS" --host 0.0.0.0 --port 8000 --no-advertise
  --served-model-name "$TRELLISMX_SERVED"
  --api-key-file /run/inference/api-key
  --max-concurrency "$MAX_CONCURRENCY"
  "${TRELLISMX_CARD_ARGS[@]}"
  ${TABLE_ARGS[@]+"${TABLE_ARGS[@]}"}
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
  inference_require_comfyui_off "$TRELLISMX_GPUS" || exit 1
  echo "$TRELLISMX_MODEL_NAME Flare TP$TP_WIDTH preflight: PASS (image $TRELLISMX_IMAGE, package $PKG, container $TRELLISMX_CONTAINER)"
  echo "Launch: flare ${FLARE_ARGS[*]}"
  exit 0
fi

hyperflare_require_workstation "$SCRIPT_DIR" "$TRELLISMX_GPUS" || exit 1
inference_remove_container_if_present "$TRELLISMX_CONTAINER"
hyperflare_require_free_endpoint || exit 1
# Checked here, after the switch stopped whatever served before: the disk-table
# runtime and both caches must fit in what the host has free now.
shortfall="$(trellismx_host_memory_shortfall "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" "$PREFIX_CACHE" "$ROW_CACHE")"
[ "$shortfall" = 0 ] || {
  echo "error: host memory is $shortfall GiB short of ${TRELLISMX_HOST_BASE_GIB} GiB + ROW_CACHE $ROW_CACHE + PREFIX_CACHE $PREFIX_CACHE; lower a cache or free memory" >&2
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
  --label ai.peterstorm.inference.parallelism="tp$TP_WIDTH" \
  --label ai.peterstorm.inference.speculation="$TRELLISMX_SPECULATION" \
  "${IDENTITY_LABELS[@]/#/--label=}" \
  --gpus all \
  --network host \
  --ipc host \
  --ulimit memlock=-1 \
  --security-opt seccomp=unconfined \
  --user "$(id -u):$(id -g)" \
  -e HOME=/flare-home \
  ${TRELLISMX_RUNTIME_ENV[@]+"${TRELLISMX_RUNTIME_ENV[@]/#/--env=}"} \
  -v "$FLARE_HOME:/flare-home" \
  -v "$PKG:/models:ro" \
  -v "$KEYFILE:/run/inference/api-key:ro" \
  "$TRELLISMX_IMAGE" \
  "${FLARE_ARGS[@]}"

printf "Started %s Flare TP%s profile '%s' (%s slots, %s tables, row cache %s, prefix cache %s). Follow: docker logs -f %s\n" \
  "$TRELLISMX_MODEL_NAME" "$TP_WIDTH" "$TRELLISMX_CONTAINER" "$MAX_CONCURRENCY" "$EMBEDDING_TABLES" "$ROW_CACHE" "$PREFIX_CACHE" "$TRELLISMX_CONTAINER"
printf "API key: %s (send as 'Authorization: Bearer <key>')\n" "$KEYFILE"
printf '%s\n' "Served model id: $TRELLISMX_SERVED."
printf '%s\n' 'Metrics: :8000/metrics (raw flare_*) and the model-labelled bridge on :8011.'
