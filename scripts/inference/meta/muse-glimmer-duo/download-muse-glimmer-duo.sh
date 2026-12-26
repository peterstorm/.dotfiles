#!/usr/bin/env bash
# Download the WARMIND Muse-Glimmer-1.5-30B NVFP4 DUO package's one-card closure (pins.sh here, 19.87 GiB)
# to desktop and check it file by file against package.manifest: the shared Flare downloader
# (deepseek/ds41-trellismx/download-ds41-trellismx.sh) on this profile's pins. Same modes:
#
#   download-muse-glimmer-duo.sh --plan | [--detach] | --wait | --verify
set -euo pipefail
export TRELLISMX_PROFILE=glimmer
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../../deepseek/ds41-trellismx/download-ds41-trellismx.sh" "$@"
