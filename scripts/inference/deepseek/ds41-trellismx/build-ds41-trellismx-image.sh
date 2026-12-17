#!/usr/bin/env bash
# Build the TrellisMX profile's image: Local Inference Lab's published Flare runtime,
# pinned by digest, with uid 1000 mapped to /flare-home (Dockerfile). Nothing is
# compiled and nothing is copied in, so the Dockerfile goes in on stdin with no build
# context, and the image does not wait for the package download. ~120 MB (119.5 MB
# built on desktop, 2026-12-13). No GPU
# needed; safe while another profile serves. It builds the selected profile's runtime
# (select-pins.sh): 1017 and 1214 share the 0.7.4 image; TRELLISMX_PROFILE=warmind builds
# the 0.7.5 one, tagged apart by version and digest.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/select-pins.sh
source "$SCRIPT_DIR/select-pins.sh"

docker build --progress=plain -t "$TRELLISMX_IMAGE" \
  --build-arg "FLARE_IMAGE=$TRELLISMX_FLARE_IMAGE" \
  - <"$SCRIPT_DIR/Dockerfile"
labels="$(docker image inspect "$TRELLISMX_IMAGE" --format "$(trellismx_image_labels_format)")"
mismatch="$(trellismx_image_matches_pins "$labels")" || { echo "error: built image $mismatch" >&2; exit 1; }
# flare resolves its state through getpwuid: uid 1000 must own /flare-home in the image.
home="$(docker run --rm --network none --entrypoint getent "$TRELLISMX_IMAGE" passwd 1000 | cut -d: -f6)"
[ "$home" = /flare-home ] || { echo "error: uid 1000's home in the image is '$home', expected /flare-home" >&2; exit 1; }
version="$(docker run --rm --network none "$TRELLISMX_IMAGE" --version)"
[ "$version" = "flare $TRELLISMX_FLARE_VERSION" ] || {
  echo "error: the image's runtime says '$version', expected 'flare $TRELLISMX_FLARE_VERSION'" >&2
  exit 1
}
echo "IMAGE OK: $TRELLISMX_IMAGE ($version, $(docker image inspect "$TRELLISMX_IMAGE" --format '{{.Id}}'))"
