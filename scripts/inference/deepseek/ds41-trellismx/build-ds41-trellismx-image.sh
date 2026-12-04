#!/usr/bin/env bash
# Build the TrellisMX profile's image: the package's own prebuilt Flare runner on a
# digest-pinned Debian 13, as uid 1000 (Dockerfile). Nothing is compiled; the image
# is ~120 MB. No GPU needed; safe while another profile serves.
#
# The context is the downloaded package's runner/ folder, so the package must have
# passed download-ds41-trellismx.sh --verify. RUNNER_DIR overrides the folder (a
# copy of the same files, e.g. to build before the full download lands); the
# Dockerfile refuses a runner whose sha256 is not the pin either way.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR/pins.sh"

ROOT="${TRELLISMX_ROOT:-$TRELLISMX_DEFAULT_ROOT}"
PKG="$ROOT/package"
if [ -n "${RUNNER_DIR:-}" ]; then
  CONTEXT="$RUNNER_DIR"
else
  grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete" 2>/dev/null || {
    echo "error: no verified package at $PKG; run download-ds41-trellismx.sh --wait (or --verify)" >&2
    exit 1
  }
  CONTEXT="$PKG/runner"
fi

docker build --progress=plain -t "$TRELLISMX_IMAGE" \
  -f "$SCRIPT_DIR/Dockerfile" \
  --build-arg "BASE_IMAGE=$TRELLISMX_BASE_IMAGE" \
  --build-arg "RUNNER_SHA256=$TRELLISMX_RUNNER_SHA256" \
  "$CONTEXT"
labels="$(docker image inspect "$TRELLISMX_IMAGE" --format "$(trellismx_image_labels_format)")"
mismatch="$(trellismx_image_matches_pins "$labels")" || { echo "error: built image $mismatch" >&2; exit 1; }
# flare resolves its state through getpwuid: uid 1000 must own /flare-home in the image.
home="$(docker run --rm --entrypoint getent "$TRELLISMX_IMAGE" passwd 1000 | cut -d: -f6)"
[ "$home" = /flare-home ] || { echo "error: uid 1000's home in the image is '$home', expected /flare-home" >&2; exit 1; }
docker run --rm "$TRELLISMX_IMAGE" --version
echo "IMAGE OK: $TRELLISMX_IMAGE ($(docker image inspect "$TRELLISMX_IMAGE" --format '{{.Id}}'))"
