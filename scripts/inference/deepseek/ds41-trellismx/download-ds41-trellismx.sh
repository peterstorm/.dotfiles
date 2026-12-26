#!/usr/bin/env bash
# Download the DeepSeek-V4.1-Flash TrellisMX 2.35 bpw Flare package's TP2 closure
# (gb202-tp2) to desktop, pinned to one revision and checked file by file against
# package.manifest.
#
#   download-ds41-trellismx.sh --plan     the space check alone: what is there, what is missing
#   download-ds41-trellismx.sh [--detach] start (or attach to) the download and return
#   download-ds41-trellismx.sh --wait     start or attach, wait, then --verify
#   download-ds41-trellismx.sh --verify   re-hash every file: write the marker, or take it away
#
# 359.84 GiB into $TRELLISMX_ROOT/package (default /models/nvme2/ds41-trellismx/package):
# only the files TRELLISMX_CLOSURE_PATTERNS select (pins.sh), not the TP1 and pooled
# deployments the same revision also carries.
# The package is served from where it lands: flare reads the 188.8 GiB of Engram
# tables from it while serving (desktop's 96 GB cannot hold them), so it must be
# local NVMe. Every start refuses unless the filesystem can take what is still
# missing plus TRELLISMX_FREE_MARGIN_BYTES (pins.sh); see the runbook for where the
# room comes from.
#
# Runs in a throwaway digest-pinned python container with a pinned huggingface_hub,
# as the v16 checkpoint download does, for the same reasons: the host has no python
# or hf CLI on purpose, xet is off because it reassembles in RAM on a 96 GB host
# that may be serving, and the container is memory-capped so a misbehaving
# downloader OOM-kills itself (and resumes), never the engine. Resumable: re-run to
# continue. Only --verify writes $PKG/.download-complete (REPO@REV) and the receipt;
# the run script refuses a package without that marker (the image build does not
# need the package).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# The selected profile's pins (select-pins.sh): 1017 by default; 1214's and
# the DUO's wrappers set TRELLISMX_PROFILE.
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/select-pins.sh
source "$SCRIPT_DIR/select-pins.sh"

ROOT="${TRELLISMX_ROOT:-$TRELLISMX_DEFAULT_ROOT}"
PKG="$ROOT/package"
MANIFEST_FILE="$TRELLISMX_PINS_DIR/package.manifest"
EXPECTED="$TRELLISMX_REPO@$TRELLISMX_REVISION"
NAME="$TRELLISMX_PROFILE_LABEL-dl"
IMAGE="python@sha256:90744cff8f32887f075c47d747a173ff333e9e98801667af93c357fa9f5e28ff"
HF_HUB_PIN="huggingface_hub[hf_xet]==1.31.0"
RECEIPT="${RECEIPT:-$HOME/.local/state/ds41/$TRELLISMX_PACKAGE_RECEIPT_NAME}"
MEMORY_CAP="${MEMORY_CAP:-3g}"
MODE="${1:---detach}"

case "$MODE" in
  --plan | --detach | --wait | --verify) ;;
  *) echo "usage: ${0##*/} [--plan|--detach|--wait|--verify]" >&2; exit 2 ;;
esac

# The manifest is what every later step trusts: its digest and its census are pinned.
[ ! -L "$MANIFEST_FILE" ] && [ "$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || {
  echo "error: $MANIFEST_FILE does not match TRELLISMX_MANIFEST_SHA256 (pins.sh)" >&2
  exit 1
}
MANIFEST="$(<"$MANIFEST_FILE")"
[ "$(trellismx_manifest_census <<<"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || {
  echo "error: $MANIFEST_FILE is not $TRELLISMX_FILES files of $TRELLISMX_BYTES bytes" >&2
  exit 1
}
for path in "$ROOT" "$PKG"; do
  [ ! -L "$path" ] || { echo "error: $path must not be a symbolic link" >&2; exit 1; }
done

# present_bytes: the bytes of manifest files already at $PKG with their final size.
present_bytes() {
  local sha size relative total=0
  while read -r sha size relative; do
    [ "$(stat -c %s "$PKG/$relative" 2>/dev/null)" = "$size" ] && total=$((total + size))
  done <<<"$MANIFEST"
  echo "$total"
}

# existing_ancestor PATH: PATH, or its nearest existing parent (whose filesystem
# the download will land on), so --plan creates nothing.
existing_ancestor() {
  local path="$1"
  while [ ! -e "$path" ]; do path="$(dirname "$path")"; done
  echo "$path"
}

require_space() {
  local anchor free mount present shortfall
  anchor="$(existing_ancestor "$PKG")"
  read -r free mount < <(df --output=avail,target -B1 "$anchor" | tail -1)
  present="$(present_bytes)"
  shortfall="$(trellismx_space_shortfall "$free" "$present")"
  printf 'SPACE: %s GiB of %s GiB present; %s GiB free on %s; %s GiB margin kept\n' \
    "$(trellismx_gib "$present")" "$(trellismx_gib "$TRELLISMX_BYTES")" "$(trellismx_gib "$free")" \
    "$mount" "$(trellismx_gib "$TRELLISMX_FREE_MARGIN_BYTES")"
  if [ "$shortfall" != 0 ]; then
    echo "error: $(trellismx_gib "$shortfall") GiB short; free that much first (runbook: Space)" >&2
    return 1
  fi
  echo "SPACE OK"
}

verify_package() {
  local receipt_tmp
  echo "Hashing $TRELLISMX_FILES files ($(trellismx_gib "$TRELLISMX_BYTES") GiB) in $PKG ..."
  inference_verify_checkpoint_manifest "$PKG" "$MANIFEST" || {
    # The run script trusts the marker and checks sizes only: left behind, it would serve these files.
    rm -f "${PKG:?}/.download-complete"
    echo "error: $PKG is not $EXPECTED, and is not marked as verified; delete the file named above and re-run --wait" >&2
    return 1
  }
  printf '%s\n' "$EXPECTED" >"$PKG/.download-complete.tmp"
  mv -f "$PKG/.download-complete.tmp" "$PKG/.download-complete"
  install -d -m 700 "$(dirname "$RECEIPT")"
  receipt_tmp="$(mktemp "$(dirname "$RECEIPT")/.trellismx-package.XXXXXX")"
  printf 'repo=%s\nrevision=%s\npath=%s\nfiles=%s\nbytes=%s\nmanifest_sha256=%s\nverified_at=%s\n' \
    "$TRELLISMX_REPO" "$TRELLISMX_REVISION" "$PKG" "$TRELLISMX_FILES" "$TRELLISMX_BYTES" \
    "$TRELLISMX_MANIFEST_SHA256" "$(date -u +%FT%TZ)" >"$receipt_tmp"
  chmod 600 "$receipt_tmp"
  mv -f "$receipt_tmp" "$RECEIPT"
  printf 'PACKAGE OK: %s (%s files, %s bytes) - receipt %s\n' "$EXPECTED" "$TRELLISMX_FILES" "$TRELLISMX_BYTES" "$RECEIPT"
}

case "$MODE" in
  --plan) require_space; exit $? ;;
  --verify) verify_package; exit $? ;;
esac

if running="$(docker inspect --format '{{.State.Running}}' "$NAME" 2>/dev/null)" && [ "$running" = true ]; then
  echo "Download container '$NAME' is already running; attaching to it."
else
  require_space
  if ! mkdir -p "$PKG" 2>/dev/null || [ ! -w "$PKG" ]; then
    sudo mkdir -p "$PKG"
    sudo chown "$(id -u):$(id -g)" "$ROOT" "$PKG"
  fi
  # A download in progress is not a verified package.
  rm -f "${PKG:?}/.download-complete"

  TOKEN_FILE="$HOME/.config/hf/token"
  EXTRA_VOLS=()
  if [ -f "$TOKEN_FILE" ]; then
    EXTRA_VOLS+=(-v "$TOKEN_FILE:/run/hf-token:ro")
  else
    echo "note: no HF token at $TOKEN_FILE - downloading unauthenticated (public repo)" >&2
  fi
  # The pinned hf CLI takes one --include per pattern (checked with --dry-run on
  # 2026-12-13: 1017's select exactly its manifest's 145 files).
  INCLUDES=""
  for pattern in "${TRELLISMX_CLOSURE_PATTERNS[@]}"; do INCLUDES+=" --include '$pattern'"; done
  # The body lives beside the package (not in /tmp) so --restart on-failure can
  # re-read it after this script exits.
  DL_SCRIPT="$ROOT/.download-package.sh"
  cat >"$DL_SCRIPT" <<EOF
set -euo pipefail
export HOME=/tmp/home HF_HOME=/tmp/home/.cache/huggingface
mkdir -p "\$HF_HOME"
if [ -r /run/hf-token ]; then cp /run/hf-token "\$HF_HOME/token"; fi
python -m pip install --quiet --no-cache-dir --user '$HF_HUB_PIN'
export PATH="\$HOME/.local/bin:\$PATH" HF_HUB_DISABLE_XET=1 HF_HUB_DISABLE_PROGRESS_BARS=1
hf download "$TRELLISMX_REPO" --revision "$TRELLISMX_REVISION" --local-dir /pkg$INCLUDES
echo DOWNLOAD_COMPLETE
EOF
  chmod 644 "$DL_SCRIPT"
  docker rm -f "$NAME" 2>/dev/null || true
  docker run -d --name "$NAME" --network host --init --restart on-failure:5 \
    --memory "$MEMORY_CAP" --memory-swap "$MEMORY_CAP" \
    --user "$(id -u):$(id -g)" \
    -v "$PKG:/pkg" \
    -v "$DL_SCRIPT:/dl.sh:ro" \
    ${EXTRA_VOLS[@]+"${EXTRA_VOLS[@]}"} \
    --entrypoint bash "$IMAGE" /dl.sh
  echo "Downloading $EXPECTED in container '$NAME' into $PKG"
fi
echo "Follow with:  docker logs -f $NAME"

if [ "$MODE" = --wait ]; then
  exit_code="$(docker wait "$NAME")"
  if [ "$exit_code" = 0 ]; then
    verify_package
  else
    echo "error: download container exited $exit_code; inspect: docker logs $NAME" >&2
    exit 1
  fi
else
  echo "When it exits 0, verify:  ${0##*/} --verify"
fi
