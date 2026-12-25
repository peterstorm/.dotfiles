#!/usr/bin/env bash
# Download the WARMIND-1214 DUO package (pins.sh here) to desktop and check it file by file
# against package.manifest: the shared TrellisMX downloader
# (deepseek/ds41-trellismx/download-ds41-trellismx.sh) on this profile's pins. Same modes:
#
#   download-ds41-1214-duo.sh --plan | [--detach] | --wait | --verify
#
# The 8 Engram files (188.83 GiB of 374.87) are byte-identical to the other 1214 packages' on
# this pool. Block-clone them into place first and hf hashes and keeps them instead of
# downloading them (runbook, *v4.0*: Package and storage).
set -euo pipefail
export TRELLISMX_PROFILE=duo
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/download-ds41-trellismx.sh" "$@"
