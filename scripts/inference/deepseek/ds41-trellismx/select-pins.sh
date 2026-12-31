# shellcheck shell=bash
# Which TrellisMX package the run and switch scripts serve: sources that package's pins.
# TRELLISMX_PROFILE names it from a fixed list, never a path, so nothing in the caller's
# environment can make these scripts source an arbitrary file:
#   1017 (default)  this directory: the `trellis` primary (since 2026-12-13)
#   1214            deepseek/ds41-1214-trellismx: Local Inference Lab's BVT v4.1 HYB-E4M3 2.54 bpw
#                   megakernel (gb202-tp2-dcp2, C=32 core, 16 slots, vision) on Flare 0.8.0; its
#                   wrappers set TRELLISMX_PROFILE=1214, and switch-primary.sh serves it as deepseek
#   duo             deepseek/ds41-1214-duo: jcartu's WARMIND-1214 DUO core (v4.0, 2.60 bpw, stock
#                   and WARMIND per request) on Flare 0.7.9; its wrappers set
#                   TRELLISMX_PROFILE=duo, and switch-primary.sh serves it as duo/duo-warmind
#   nano            mistral/nemochonk-nano-duo: jcartu's WARMIND NemoChonk Nano-95B DUO core (Mistral 5
#                   Nano, stock and WARMIND per request) on one GPU, Flare 0.7.9; its wrappers set
#                   TRELLISMX_PROFILE=nano, and switch-primary.sh serves it as nano/nano-warmind
#   glimmer         meta/muse-glimmer-duo: jcartu's WARMIND Muse-Glimmer-1.5-30B NVFP4 DUO core (stock
#                   and WARMIND per request) on one GPU, Flare 0.7.9; its wrappers set
#                   TRELLISMX_PROFILE=glimmer, and switch-primary.sh serves it as
#                   glimmer/glimmer-warmind
# Exported, so the run script the switch launches serves the same package. Sets
# TRELLISMX_PINS_DIR (the pins' directory: its package.manifest and downloader). The image
# build (build-ds41-trellismx-image.sh) and the downloader (download-ds41-trellismx.sh) source this too.
case "${TRELLISMX_PROFILE:-1017}" in
  1017) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" ;;
  1214) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ds41-1214-trellismx" && pwd)" ;;
  duo) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ds41-1214-duo" && pwd)" ;;
  nano) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../mistral/nemochonk-nano-duo" && pwd)" ;;
  glimmer) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../meta/muse-glimmer-duo" && pwd)" ;;
  *) echo "error: TRELLISMX_PROFILE must be 1017, 1214, duo, nano or glimmer, not '$TRELLISMX_PROFILE'" >&2; exit 2 ;;
esac
TRELLISMX_PROFILE="${TRELLISMX_PROFILE:-1017}"
export TRELLISMX_PROFILE
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$TRELLISMX_PINS_DIR/pins.sh"
