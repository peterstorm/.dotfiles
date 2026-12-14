#!/usr/bin/env bash
# Download DeepSeek-V4.1-Flash-1214 (pins.sh: one revision, the 66 files of checkpoint.manifest,
# 475.3 GiB) to the desktop, checked file by file against the manifest.
#
#   download-ds41-1214.sh --plan     the space check alone: what is there, what is missing
#   download-ds41-1214.sh [--detach] start (or attach to) the download and return
#   download-ds41-1214.sh --wait     start or attach, wait, then --verify
#   download-ds41-1214.sh --verify   re-hash every file; on success write the marker
#
# Into HF (default /models/nvme2/ds41-1214/hf): the Checkpoint ds4-native reads directly. The Expert
# store and the Engram copy are built from it once; afterwards only what serving reads stays (config,
# index, tokenizer, the DSpark head's shards 44-46 and the Engram shards 47-48, which the copy is
# checked against at every open). Every start refuses unless the file system
# can take what is still missing plus DS41_1214_FREE_MARGIN_BYTES.
#
# Runs as the TrellisMX download does, for the same reasons: a throwaway digest-pinned python
# container with a pinned huggingface_hub (the host has no python on purpose), xet off (it
# reassembles in RAM on a 96 GB host that may be serving), memory-capped so a misbehaving
# downloader OOM-kills itself and resumes, never the engine. With xet off, the hub client refuses a
# file over 50 GB, so the two Engram shards (101.5 GB each) come by HTTP range requests instead, in
# the same container (fetch-ranges.py: 8 ranges a file, progress flushed to disk, resumed on
# restart). Resumable: re-run to continue. Only
# --verify writes $HF/.download-complete (REPO@REV); nothing is built from a checkpoint without it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# shellcheck source=scripts/inference/deepseek/ds41-1214-native/pins.sh
source "$SCRIPT_DIR/pins.sh"

HF="${HF:-$DS41_1214_DEFAULT_HF}"
ROOT="$(dirname "$HF")"
MANIFEST_FILE="$SCRIPT_DIR/checkpoint.manifest"
EXPECTED="$DS41_1214_REPO@$DS41_1214_REVISION"
NAME="ds41-1214-dl"
IMAGE="python@sha256:90744cff8f32887f075c47d747a173ff333e9e98801667af93c357fa9f5e28ff"
HF_HUB_PIN="huggingface_hub[hf_xet]==1.31.0"
RECEIPT="${RECEIPT:-$HOME/.local/state/ds41/ds41-1214-checkpoint.txt}"
MEMORY_CAP="${MEMORY_CAP:-3g}"
MODE="${1:---detach}"

case "$MODE" in
  --plan | --detach | --wait | --verify) ;;
  *) echo "usage: ${0##*/} [--plan|--detach|--wait|--verify]" >&2; exit 2 ;;
esac

die() { echo "error: $*" >&2; exit 1; }

# The manifest is what every later step trusts: its digest and its census are pinned.
[ ! -L "$MANIFEST_FILE" ] && [ "$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)" = "$DS41_1214_MANIFEST_SHA256" ] ||
  die "$MANIFEST_FILE does not match DS41_1214_MANIFEST_SHA256 (pins.sh)"
MANIFEST="$(<"$MANIFEST_FILE")"
[ "$(ds41_1214_manifest_census <<<"$MANIFEST")" = "$DS41_1214_FILES $DS41_1214_BYTES" ] ||
  die "$MANIFEST_FILE is not $DS41_1214_FILES files of $DS41_1214_BYTES bytes"
for path in "$ROOT" "$HF"; do
  [ ! -L "$path" ] || die "$path must not be a symbolic link"
done

# present_bytes: the bytes of manifest files already in $HF at their final size.
present_bytes() {
  local size relative total=0
  while read -r _ size relative; do
    [ "$(stat -c %s "$HF/$relative" 2>/dev/null)" = "$size" ] && total=$((total + size))
  done <<<"$MANIFEST"
  echo "$total"
}

# existing_ancestor PATH: PATH, or its nearest existing parent (whose file system the download
# lands on), so --plan creates nothing.
existing_ancestor() {
  local path="$1"
  while [ ! -e "$path" ]; do path="$(dirname "$path")"; done
  echo "$path"
}

require_space() {
  local free mount present shortfall
  read -r free mount < <(df --output=avail,target -B1 "$(existing_ancestor "$HF")" | tail -1)
  present="$(present_bytes)"
  shortfall="$(ds41_1214_space_shortfall "$free" "$present")"
  printf 'SPACE: %s GiB of %s GiB present; %s GiB free on %s; %s GiB margin kept\n' \
    "$(ds41_1214_gib "$present")" "$(ds41_1214_gib "$DS41_1214_BYTES")" "$(ds41_1214_gib "$free")" \
    "$mount" "$(ds41_1214_gib "$DS41_1214_FREE_MARGIN_BYTES")"
  [ "$shortfall" = 0 ] || { echo "error: $(ds41_1214_gib "$shortfall") GiB short; free that much first" >&2; return 1; }
  echo "SPACE OK"
}

verify_checkpoint() {
  local receipt_tmp
  echo "Hashing $DS41_1214_FILES files ($(ds41_1214_gib "$DS41_1214_BYTES") GiB) in $HF ..."
  inference_verify_checkpoint_manifest "$HF" "$MANIFEST" || return 1
  printf '%s\n' "$EXPECTED" >"$HF/.download-complete.tmp"
  mv -f "$HF/.download-complete.tmp" "$HF/.download-complete"
  install -d -m 700 "$(dirname "$RECEIPT")"
  receipt_tmp="$(mktemp "$(dirname "$RECEIPT")/.ds41-1214-checkpoint.XXXXXX")"
  printf 'repo=%s\nrevision=%s\npath=%s\nfiles=%s\nbytes=%s\nmanifest_sha256=%s\nverified_at=%s\n' \
    "$DS41_1214_REPO" "$DS41_1214_REVISION" "$HF" "$DS41_1214_FILES" "$DS41_1214_BYTES" \
    "$DS41_1214_MANIFEST_SHA256" "$(date -u +%FT%TZ)" >"$receipt_tmp"
  chmod 600 "$receipt_tmp"
  mv -f "$receipt_tmp" "$RECEIPT"
  printf 'CHECKPOINT OK: %s (%s files, %s bytes) - receipt %s\n' "$EXPECTED" "$DS41_1214_FILES" "$DS41_1214_BYTES" "$RECEIPT"
}

case "$MODE" in
  --plan) require_space; exit $? ;;
  --verify) verify_checkpoint; exit $? ;;
esac

if running="$(docker inspect --format '{{.State.Running}}' "$NAME" 2>/dev/null)" && [ "$running" = true ]; then
  echo "Download container '$NAME' is already running; attaching to it."
else
  require_space
  if ! mkdir -p "$HF" 2>/dev/null || [ ! -w "$HF" ]; then
    sudo mkdir -p "$HF"
    sudo chown "$(id -u):$(id -g)" "$ROOT" "$HF"
  fi
  # A download in progress is not a verified checkpoint.
  rm -f "${HF:?}/.download-complete"

  TOKEN_FILE="$HOME/.config/hf/token"
  EXTRA_VOLS=()
  if [ -f "$TOKEN_FILE" ]; then
    EXTRA_VOLS+=(-v "$TOKEN_FILE:/run/hf-token:ro")
  else
    echo "note: no HF token at $TOKEN_FILE - downloading unauthenticated (public repo)" >&2
  fi
  # The manifest's paths, named one by one: exactly its files, nothing the revision also carries.
  # The hub client takes those within its limit; fetch-ranges.py the Engram shards over it (pins.sh).
  FILES="$(ds41_1214_hub_files <<<"$MANIFEST" | awk '{ printf " %s", $1 }')"
  RANGED="$(ds41_1214_ranged_files <<<"$MANIFEST" | awk '{ printf " %s %s", $1, $2 }')"
  # The body lives beside the checkpoint (not in /tmp) so --restart on-failure can re-read it
  # after this script exits.
  DL_SCRIPT="$ROOT/.download-checkpoint.sh"
  cat >"$DL_SCRIPT" <<EOF
set -euo pipefail
export HOME=/tmp/home HF_HOME=/tmp/home/.cache/huggingface
mkdir -p "\$HF_HOME"
if [ -r /run/hf-token ]; then cp /run/hf-token "\$HF_HOME/token"; fi
python -m pip install --quiet --no-cache-dir --user '$HF_HUB_PIN'
export PATH="\$HOME/.local/bin:\$PATH" HF_HUB_DISABLE_XET=1 HF_HUB_DISABLE_PROGRESS_BARS=1
hf download "$DS41_1214_REPO"$FILES --revision "$DS41_1214_REVISION" --local-dir /hf
python -I /fetch-ranges.py "https://huggingface.co/$DS41_1214_REPO/resolve/$DS41_1214_REVISION" /hf$RANGED
echo DOWNLOAD_COMPLETE
EOF
  chmod 644 "$DL_SCRIPT"
  docker rm -f "$NAME" 2>/dev/null || true
  docker run -d --name "$NAME" --network host --init --restart on-failure:5 \
    --memory "$MEMORY_CAP" --memory-swap "$MEMORY_CAP" \
    --user "$(id -u):$(id -g)" \
    -v "$HF:/hf" \
    -v "$DL_SCRIPT:/dl.sh:ro" \
    -v "$SCRIPT_DIR/fetch-ranges.py:/fetch-ranges.py:ro" \
    ${EXTRA_VOLS[@]+"${EXTRA_VOLS[@]}"} \
    --entrypoint bash "$IMAGE" /dl.sh >/dev/null
  echo "Downloading $EXPECTED in container '$NAME' into $HF"
fi
echo "Follow with:  docker logs -f $NAME"

if [ "$MODE" = --wait ]; then
  exit_code="$(docker wait "$NAME")"
  [ "$exit_code" = 0 ] || die "download container exited $exit_code; inspect: docker logs $NAME"
  verify_checkpoint
else
  echo "When it exits 0, verify:  ${0##*/} --verify"
fi
