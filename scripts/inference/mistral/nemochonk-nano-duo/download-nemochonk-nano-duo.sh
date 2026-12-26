#!/usr/bin/env bash
# Download the WARMIND NemoChonk Nano-95B DUO package's one-card closure (pins.sh here, 56.89 GiB)
# to desktop and check it file by file against package.manifest: the shared Flare downloader
# (deepseek/ds41-trellismx/download-ds41-trellismx.sh) on this profile's pins. Same modes:
#
#   download-nemochonk-nano-duo.sh --plan | [--detach] | --wait | --verify
set -euo pipefail
export TRELLISMX_PROFILE=nano
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../../deepseek/ds41-trellismx/download-ds41-trellismx.sh" "$@"
