#!/usr/bin/env bash
# Download the DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw Flare package's TP2 closure
# (gb202-tp2) to desktop, pinned to one revision and checked file by file against
# package.manifest. It is deepseek/ds41-trellismx/download-ds41-trellismx.sh on this
# profile's pins (pins.sh here, which sources 1017's and overrides the package).
#
#   download-ds41-1214-trellismx.sh --plan     the space check alone: what is there, what is missing
#   download-ds41-1214-trellismx.sh [--detach] start (or attach to) the download and return
#   download-ds41-1214-trellismx.sh --wait     start or attach, wait, then --verify
#   download-ds41-1214-trellismx.sh --verify   re-hash every file; on success write the marker
#
# 358.28 GiB into $TRELLISMX_ROOT/package (default /models/ds41/trellismx-1214/package, its own
# dataset on the pool). The dataset's 16K records are for the Engram tables Flare reads at random
# from the package while serving, so it must be local NVMe; the pool is.
#
# After a re-pin (TRELLISMX_REVISION, package.manifest and its pins), re-run: files whose content
# already matches are kept by hf, and --verify catches any that changed.
set -euo pipefail
export TRELLISMX_PROFILE=1214
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/download-ds41-trellismx.sh" "$@"
