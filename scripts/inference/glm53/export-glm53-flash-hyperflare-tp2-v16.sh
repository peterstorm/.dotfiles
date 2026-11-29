#!/usr/bin/env bash
# Export the GLM-5.3 Hyperflare TP2 package (2 GPUs, 8 slots, images).
#
# Runs the recipe's own export-glm-tp2.sh (vendored byte-for-byte in
# glm53-v16-hyperflare/, git blob f2bcc006…) inside the locally built
# Hyperflare image, from the fork checkout at /opt/flare, against the variant's
# checkpoint (v16: the downloaded FP4-Local one). The checkpoint is mounted
# read-only at /ckpt/<model> so its directory name — which Hyperflare uses as the
# model name — is kept (glm53-fp4-local for v16).
#
# Persistent state lives under /models/glm53-hyperflare (rpool/models, not
# /home): flare-home/ is the container's $HOME, so the package store
# (~/.cache/flare/cores), the shared kernel-tuning cache
# (~/.cache/flare/kernels), FlashInfer/Triton JIT caches and the local
# package-signing key (~/.config/flare) survive between export and serve;
# brrr-ext/ keeps the torch extension builds. The checkpoints are read from
# CKPT_ROOT, by default HYPERFLARE_CHECKPOINT_ROOT (hyperflare-variants.sh): the
# second NVMe's /models/nvme2/glm53-hyperflare since 2026-11-29.
#
# The image is the fork's plus FlashInfer #113 (the GLM DCP decode-pool
# negative-slot write); the kernel is compiled into the package, so the receipt
# records the fixes it was exported with and the run script refuses a package
# exported without them.
#
# Requires both GPUs idle (stop the serving profile first; this script never
# stops anything). Export at the power limit you serve with: kernel tuning
# measures the cards as they run (recipe EXPORT.md). On success it writes the
# package receipt the run script serves from.
#
# VARIANT (default v16) picks the checkpoint, receipt and log; the checkpoint
# directory is derived from it (hyperflare-variants.sh), never passed beside it.
# `VARIANT=uncensored` exports the converted dealignai checkpoint
# (glm53-uncensored-convert.py) next to v16 without touching v16's package; a
# built variant must carry its build receipt (hyperflare_variant_build_receipt).
#
# See scripts/inference/runbooks/glm53-flash-hyperflare-tp2-v16-runbook-2026-11-13.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/glm53/hyperflare-variants.sh
source "$SCRIPT_DIR/hyperflare-variants.sh"
IMAGE="peterstorm/glm53-hyperflare:ac9136b-fi113-cu131"
HYPERFLARE_COMMIT="ac9136b02c7c523f12d6e628e9d94f41006312ea"
FLASHINFER_FIXES="fi113"
RECIPE_EXPORT="$SCRIPT_DIR/glm53-v16-hyperflare/export-glm-tp2.sh"
RECIPE_EXPORT_BLOB="f2bcc006e3b63c0add107396bfe8f85f4832e502"
ROOT_HOST="${ROOT_HOST:-/models/glm53-hyperflare}"
CKPT_ROOT="${CKPT_ROOT:-$HYPERFLARE_CHECKPOINT_ROOT}"
# MODEL is the checkpoint directory, which Hyperflare also uses as the model name.
VARIANT="${VARIANT:-v16}"
MODEL="$(hyperflare_resolve_model "$VARIANT")" || exit 2
CKPT_HOST="$CKPT_ROOT/$MODEL"
FLARE_HOME="$ROOT_HOST/flare-home"
BRRR_EXT="$ROOT_HOST/brrr-ext"
NAME="glm53-flash-hyperflare-tp2-$VARIANT-export"
PACKAGE_RECEIPT="$ROOT_HOST/package-$VARIANT.txt"
LOG="$ROOT_HOST/export-$VARIANT-$(date +%Y%m%d%H%M%S).log"
# VISION=1 (recipe default) keeps image input; VISION=0 exports text-only
# (+7.2% KV at TP2). CONC=8 is the recipe's TP2 slot count.
VISION="${VISION:-1}"
CONC="${CONC:-8}"

die() { echo "error: $*" >&2; exit 1; }

# The image's uid-1000 user has home /flare-home so the Rust flare CLI
# (getpwuid) and the Python exporter ($HOME) share one store; see Dockerfile.
[ "$(id -u)" = 1000 ] || die "run as uid 1000 (the image maps only uid 1000's home to /flare-home)"

[ "$(git hash-object "$RECIPE_EXPORT")" = "$RECIPE_EXPORT_BLOB" ] \
  || die "vendored recipe export script drifted from blob $RECIPE_EXPORT_BLOB"
if BUILD_RECEIPT="$(hyperflare_variant_build_receipt "$VARIANT")"; then
  # A built checkpoint carries the receipt of the tool that built it.
  [ -r "$CKPT_HOST/config.json" ] && [ -r "$CKPT_HOST/$BUILD_RECEIPT" ] \
    || die "no built checkpoint (config.json + $BUILD_RECEIPT) at $CKPT_HOST"
else
  ROOT_HOST="$CKPT_ROOT" "$SCRIPT_DIR/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh" --verify
fi

labels="$(docker image inspect "$IMAGE" \
  --format '{{index .Config.Labels "ai.peterstorm.inference.hyperflare-commit"}} {{index .Config.Labels "ai.peterstorm.inference.flashinfer-fixes"}}' 2>/dev/null)" \
  || die "image $IMAGE is absent; run build-glm53-flash-hyperflare-tp2-v16-image.sh"
read -r label fixes <<<"$labels"
[ "$label" = "$HYPERFLARE_COMMIT" ] || die "image $IMAGE was built from $label, expected $HYPERFLARE_COMMIT"
[ "$fixes" = "$FLASHINFER_FIXES" ] || die "image $IMAGE carries FlashInfer fixes '${fixes:-<none>}', expected $FLASHINFER_FIXES"

mapfile -t used < <(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits)
[ "${#used[@]}" -eq 2 ] || die "expected two GPUs, found ${#used[@]}"
for mib in "${used[@]}"; do
  ((${mib// /} <= 1024)) || die "a GPU has ${mib// /} MiB in use; stop every GPU workload before exporting"
done

mkdir -p "$FLARE_HOME" "$BRRR_EXT"
docker rm -f "$NAME" >/dev/null 2>&1 || true
echo "Exporting $MODEL as $VARIANT (VISION=$VISION CONC=$CONC) — log: $LOG"
# Inside an || so errexit does not end the script at a failed export before the
# named error; under pipefail the status is docker's (or tee's, if the log fails).
status=0
docker run --rm --name "$NAME" \
  --gpus all --ipc host --shm-size 32g \
  --ulimit memlock=-1 --ulimit stack=67108864:67108864 \
  --security-opt seccomp=unconfined \
  --user "$(id -u):$(id -g)" \
  -e HOME=/flare-home -e CUDA_HOME=/usr/local/cuda \
  -e CKPT="/ckpt/$MODEL" -e VISION="$VISION" -e CONC="$CONC" \
  -v "$CKPT_HOST:/ckpt/$MODEL:ro" \
  -v "$FLARE_HOME:/flare-home" \
  -v "$BRRR_EXT:/opt/flare/.brrr-ext" \
  -v "$RECIPE_EXPORT:/recipe/export-glm-tp2.sh:ro" \
  -w /opt/flare \
  --entrypoint bash "$IMAGE" /recipe/export-glm-tp2.sh 2>&1 | tee "$LOG" || status=$?
[ "$status" -eq 0 ] || die "export exited $status; see $LOG"

entry="$(sed -nE "s|^Exported cache entry: .*/($MODEL/gb202-tp2-[0-9]+)$|\1|p" "$LOG" | tail -1)"
[ -n "$entry" ] || die "export log has no 'Exported cache entry: .../$MODEL/gb202-tp2-<ts>' line"
package="${entry%%/*}@${entry##*/}"
plan_line="$(grep -E 'Plan cache\.|Graph catalog' "$LOG" | tail -2 | tr '\n' ' ')"
tmp="$(mktemp "$ROOT_HOST/.package-$VARIANT.XXXXXX")"
printf 'model=%s\npackage=%s\nhyperflare_commit=%s\nflashinfer_fixes=%s\nvision=%s\nconc=%s\nexported_at=%s\nlog=%s\nplan=%s\n' \
  "$MODEL" "$package" "$HYPERFLARE_COMMIT" "$FLASHINFER_FIXES" "$VISION" "$CONC" "$(date -Is)" "$LOG" "$plan_line" >"$tmp"
mv -f "$tmp" "$PACKAGE_RECEIPT"
echo "PACKAGE OK: $package — receipt $PACKAGE_RECEIPT"
