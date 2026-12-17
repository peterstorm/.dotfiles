# shellcheck shell=bash
# Which TrellisMX package the run and switch scripts serve: sources that package's pins.
# TRELLISMX_PROFILE names it from a fixed list, never a path, so nothing in the caller's
# environment can make these scripts source an arbitrary file:
#   1017 (default)  this directory: the `trellis` primary (since 2026-12-13)
#   1214            deepseek/ds41-1214-trellismx, whose pins source these and override only
#                   the package, its names and its root; its run and switch scripts are
#                   wrappers that set TRELLISMX_PROFILE=1214
#   warmind         deepseek/ds41-1214-warmind: jcartu's WARMIND-1214 DUO package (1214's
#                   TrellisMX weights re-exported for Flare 0.7.5 with per-request steering),
#                   whose pins also override the trust pins and the runtime image
# Exported, so the run script the switch launches serves the same package. Sets
# TRELLISMX_PINS_DIR (the pins' directory: its package.manifest and downloader).
case "${TRELLISMX_PROFILE:-1017}" in
  1017) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" ;;
  1214) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ds41-1214-trellismx" && pwd)" ;;
  warmind) TRELLISMX_PINS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../ds41-1214-warmind" && pwd)" ;;
  *) echo "error: TRELLISMX_PROFILE must be 1017, 1214 or warmind, not '$TRELLISMX_PROFILE'" >&2; exit 2 ;;
esac
TRELLISMX_PROFILE="${TRELLISMX_PROFILE:-1017}"
export TRELLISMX_PROFILE
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$TRELLISMX_PINS_DIR/pins.sh"
