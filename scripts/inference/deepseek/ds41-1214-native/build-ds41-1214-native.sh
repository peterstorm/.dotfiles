#!/usr/bin/env bash
# Derive what DeepSeek-V4.1-Flash-1214 is served from, out of its verified Checkpoint (pins.sh), with
# the pinned ds4-native's own tools. No GPU is needed; serving may go on beside it.
#
#   build-ds41-1214-native.sh --plan   each step's state and the space it needs; changes nothing
#   build-ds41-1214-native.sh --all    every step not yet done, in order
#   build-ds41-1214-native.sh STEP     one step: layout, store, backbone, prune, engram or warmind
#
# The steps, each done once and marked done only after it is checked:
#   layout    the Engram layout file, derived from config.json and the tokenizer (ds4-native
#             tools/engram-layout, in its pinned python container): NATIVE/engram-layout.safetensors
#   store     the Expert store, the released MXFP4 Experts repacked into their records
#             (ds4n-store-build), then every record compared with the Checkpoint (--verify):
#             NATIVE/experts.ds4n, ~290 GB on the pool
#   backbone  the dense tensors by HTTP range requests at the pinned revision (ds4-native
#             tools/hf-backbone), its header naming REPO@REV: NATIVE/backbone.safetensors
#   prune     the shards serving no longer reads (1-43, pins.sh) deleted from the Checkpoint once the
#             store is verified; config, index, tokenizer and shards 44-48 stay
#   engram    the Engram copy (ds4n-engram-copy, which compares every row it writes), then the check
#             the engine makes at each open: ENGRAM, ~203 GB on the second NVMe
#   warmind   WARMIND-1214's Backbone (pins.sh), fetched like DeepSeek's from jcartu's revision, then
#             compared with DeepSeek's Backbone tensor by tensor (verify-derivative-backbone.py):
#             the 132 declared tensors differ, every other byte is DeepSeek's.
#             NATIVE/warmind/backbone.safetensors, ~10 GB; the `warmind` primary serves it
#
# Every product names its source: the store's header and the layout file carry REPO@REV, and
# the engine refuses a store and a layout file that name different ones. Each step refuses to start
# without room for what it writes plus DS41_1214_FREE_MARGIN_BYTES. The engine and its tools come
# from run-ds41-1214-native.sh --install. Re-running is safe: a done step is skipped, and an
# interrupted store build resumes into the same file.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-1214-native/pins.sh
source "$SCRIPT_DIR/pins.sh"

IMAGE="ds4-native-dev:2"
HF="${HF:-$DS41_1214_DEFAULT_HF}"
NATIVE="${NATIVE:-$DS41_1214_NATIVE}"
ENGRAM="${ENGRAM:-$DS41_1214_ENGRAM}"
CHECKPOINT="$DS41_1214_REPO@$DS41_1214_REVISION"
C12="${DS41_1214_DS4N_COMMIT:0:12}"
TOOLS="$NATIVE/tools-$C12"
STORE_BUILD="$NATIVE/bin/ds4n-store-build-$C12"
ENGRAM_COPY="$NATIVE/bin/ds4n-engram-copy-$C12"
LAYOUT="$NATIVE/engram-layout.safetensors"
STORE="$NATIVE/experts.ds4n"
BACKBONE="$NATIVE/backbone.safetensors"
WARMIND="$DS41_1214_WARMIND_SOURCE"
WARMIND_BACKBONE="$NATIVE/warmind/backbone.safetensors"
MANIFEST_FILE="$SCRIPT_DIR/checkpoint.manifest"
THREADS="${THREADS:-16}"
STEPS=(layout store backbone prune engram warmind)
MODE="${1:---plan}"

die() { echo "error: $*" >&2; exit 1; }

case "$MODE" in
  --plan | --all | layout | store | backbone | prune | engram | warmind) ;;
  *) echo "usage: ${0##*/} [--plan|--all|layout|store|backbone|prune|engram|warmind]" >&2; exit 2 ;;
esac

# --- what every step stands on ----------------------------------------------------------------
[ "$(cat "$HF/.download-complete" 2>/dev/null)" = "$CHECKPOINT" ] ||
  die "$HF holds no verified $CHECKPOINT (download-ds41-1214.sh --verify)"
[ "$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)" = "$DS41_1214_MANIFEST_SHA256" ] ||
  die "$MANIFEST_FILE does not match DS41_1214_MANIFEST_SHA256 (pins.sh)"
for path in "$NATIVE" "$HF" "$(dirname "$ENGRAM")"; do
  [ ! -L "$path" ] || die "$path must not be a symbolic link"
done

# Each step's mark: the source it was done for (the Checkpoint; WARMIND's REPO@REV for warmind),
# written only after the step's check passed.
mark() { echo "$NATIVE/.built-$1"; }
source_of_step() { if [ "$1" = warmind ]; then echo "$WARMIND"; else echo "$CHECKPOINT"; fi; }
done_step() { [ "$(cat "$(mark "$1")" 2>/dev/null)" = "$(source_of_step "$1")" ]; }
set_done() {
  source_of_step "$1" >"$(mark "$1").tmp"
  mv -f "$(mark "$1").tmp" "$(mark "$1")"
  echo "== $1: done"
}

# free_bytes PATH: what the file system holding PATH (or its nearest existing parent) can take.
# df, never `zpool list`: a pool's slop reserve makes zpool overstate what a dataset can write.
free_bytes() {
  local path="$1"
  while [ ! -e "$path" ]; do path="$(dirname "$path")"; done
  df --output=avail -B1 "$path" | tail -1 | tr -d ' '
}

# require_room STEP PATH WRITES: refuse STEP unless PATH's file system takes WRITES more bytes.
require_room() {
  local free shortfall
  free="$(free_bytes "$2")"
  shortfall="$(ds41_1214_step_shortfall "$free" "$3")"
  [ "$shortfall" = 0 ] ||
    die "$1 writes $(ds41_1214_gib "$3") GiB to $2 with $(ds41_1214_gib "$free") GiB free: free $(ds41_1214_gib "$shortfall") GiB first"
}

# The pinned image runs the engine's tools: io_uring wants seccomp lifted, and each path is mounted
# at its own path (the Checkpoint read-only).
tool() {
  docker run --rm --user "$(id -u):$(id -g)" --security-opt seccomp=unconfined \
    -v "$NATIVE:$NATIVE" -v "$HF:$HF:ro" "$@"
}

need_tools() {
  [ -x "$STORE_BUILD" ] && [ -x "$ENGRAM_COPY" ] && [ -d "$TOOLS/engram-layout" ] && [ -d "$TOOLS/hf-backbone" ] ||
    die "the engine's tools for $C12 are not installed: run-ds41-1214-native.sh --install"
  docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE is absent (ds4-native: scripts/dev.sh image)"
}

# The source hf-backbone recorded in a Backbone's safetensors header (__metadata__.source).
backbone_source() {
  local header
  header="$(head -c 8 "$1" | od -An -tu8 | tr -d ' ')"
  dd if="$1" iflag=skip_bytes,count_bytes skip=8 count="$header" status=none | jq -r '.__metadata__.source // empty'
}

# --- the steps --------------------------------------------------------------------------------
step_layout() {
  "$TOOLS/engram-layout/run.sh" --checkpoint "$HF" --source "$CHECKPOINT" --out "$LAYOUT"
  set_done layout
}

step_store() {
  [ -e "$STORE" ] || require_room store "$NATIVE" "$DS41_1214_STORE_BYTES"
  tool "$IMAGE" "$STORE_BUILD" --out "$STORE" --source-revision "$CHECKPOINT" --threads "$THREADS" "$HF"
  # Every record against the Checkpoint, byte for byte. --verify exits non-zero on a difference but
  # skips a layer whose shards are absent, so its summary must count every Expert of the store.
  local summary
  summary="$(tool "$IMAGE" "$STORE_BUILD" --out "$STORE" --verify --threads "$THREADS" "$HF")"
  echo "$summary"
  [[ "$summary" == "verified $DS41_1214_EXPERTS Experts "*", all records identical" ]] ||
    die "the store's verification did not cover all $DS41_1214_EXPERTS Experts"
  set_done store
}

# fetch_backbone REPO REVISION OUT: the dense tensors at REPO@REVISION by HTTP range requests
# (hf-backbone), into OUT.part, which must name REPO@REVISION in its header.
fetch_backbone() {
  local bun dir
  dir="$(dirname "$3")"
  bun="$(PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH" command -v bun)" || die "bun is not installed"
  (cd "$TOOLS" &&
    "$bun" hf-backbone/cli.ts plan "$1" "$2" "$dir/backbone-plan.json" &&
    "$bun" hf-backbone/cli.ts download "$dir/backbone-plan.json" "$3.part")
  [ "$(backbone_source "$3.part")" = "$1@$2" ] || die "$3.part does not name $1@$2"
}

step_backbone() {
  require_room backbone "$NATIVE" "$DS41_1214_BACKBONE_BYTES"
  fetch_backbone "$DS41_1214_REPO" "$DS41_1214_REVISION" "$BACKBONE"
  mv -f "$BACKBONE.part" "$BACKBONE"
  sha256sum "$BACKBONE" >"$BACKBONE.sha256"
  set_done backbone
  # WARMIND's Backbone was checked against the one just replaced: it must be checked again.
  rm -f "$(mark warmind)"
}

step_warmind() {
  done_step backbone || die "warmind is checked against DeepSeek's Backbone: build backbone first"
  require_room warmind "$NATIVE" "$DS41_1214_BACKBONE_BYTES"
  mkdir -p "$(dirname "$WARMIND_BACKBONE")"
  fetch_backbone "$DS41_1214_WARMIND_REPO" "$DS41_1214_WARMIND_REVISION" "$WARMIND_BACKBONE"
  tool -v "$SCRIPT_DIR/verify-derivative-backbone.py:/verify.py:ro" "$IMAGE" python3 -I /verify.py \
    --edited "$DS41_1214_WARMIND_EDITED_RE" --count "$DS41_1214_WARMIND_EDITED" "$BACKBONE" "$WARMIND_BACKBONE.part" ||
    die "$WARMIND_BACKBONE.part is not DeepSeek's Backbone with WARMIND's $DS41_1214_WARMIND_EDITED declared edits"
  mv -f "$WARMIND_BACKBONE.part" "$WARMIND_BACKBONE"
  sha256sum "$WARMIND_BACKBONE" >"$WARMIND_BACKBONE.sha256"
  set_done warmind
}

step_prune() {
  done_step store || die "prune deletes the Experts' shards: the store must be built and verified first"
  local size path freed=0
  while read -r size path; do
    if [ -e "$HF/$path" ]; then
      rm -f "${HF:?}/$path"
      freed=$((freed + size))
    fi
  done < <(ds41_1214_pruned_shards <"$MANIFEST_FILE")
  echo "deleted the Experts' shards (1-43): $(ds41_1214_gib "$freed") GiB freed in $HF"
  set_done prune
}

step_engram() {
  [ -e "$ENGRAM" ] || require_room engram "$ENGRAM" "$DS41_1214_ENGRAM_BYTES"
  local dir
  dir="$(dirname "$ENGRAM")"
  # The copy compares every row it writes with the Checkpoint's; --check is what the engine does
  # at each open (the header, the size and sampled rows).
  tool -v "$dir:$dir" "$IMAGE" "$ENGRAM_COPY" --out "$ENGRAM" "$HF"
  tool -v "$dir:$dir:ro" "$IMAGE" "$ENGRAM_COPY" --check "$ENGRAM" "$HF" ||
    die "the Engram copy $ENGRAM does not check against $HF"
  set_done engram
}

if [ "$MODE" = --plan ]; then
  printf 'Checkpoint %s in %s; engine %s\n' "$CHECKPOINT" "$HF" "$C12"
  for s in "${STEPS[@]}"; do
    if done_step "$s"; then echo "  $s: done"; else echo "  $s: to do"; fi
  done
  printf 'free: %s GiB in %s (store %s GiB, Backbone %s GiB); %s GiB on %s (Engram copy %s GiB, after the prune frees %s GiB)\n' \
    "$(ds41_1214_gib "$(free_bytes "$NATIVE")")" "$NATIVE" "$(ds41_1214_gib "$DS41_1214_STORE_BYTES")" \
    "$(ds41_1214_gib "$DS41_1214_BACKBONE_BYTES")" "$(ds41_1214_gib "$(free_bytes "$ENGRAM")")" "$(dirname "$ENGRAM")" \
    "$(ds41_1214_gib "$DS41_1214_ENGRAM_BYTES")" \
    "$(ds41_1214_gib "$(ds41_1214_pruned_shards <"$MANIFEST_FILE" | awk '{ b += $1 } END { print b + 0 }')")"
  exit 0
fi

need_tools
mkdir -p "$NATIVE"
if [ "$MODE" = --all ]; then
  for s in "${STEPS[@]}"; do
    if done_step "$s"; then echo "== $s: already done"; else echo "== $s"; "step_$s"; fi
  done
  echo "built: $CHECKPOINT (store, Backbone, layout file and Engram copy) and $WARMIND's Backbone; serve with run-ds41-1214-native.sh"
else
  echo "== $MODE"
  "step_$MODE"
fi
