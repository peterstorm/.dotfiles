#!/usr/bin/env bash
# DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw on Flare, TP2: the 1017 profile's run script
# (deepseek/ds41-trellismx/run-ds41-trellismx.sh) serving this package. Everything but the
# package, its names and its root is the 1017 profile's: the image, the trust pins, the card's
# serving settings, every knob (MAX_CONCURRENCY, EMBEDDING_TABLES, ROW_CACHE, PREFIX_CACHE,
# SCHEDULER, PCIE_PERF_CHECK) and the workstation gates. Same modes:
#
#   run-ds41-1214-trellismx.sh --preflight | --identity | [--launch]
#
# Runbook: scripts/inference/runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md
set -euo pipefail
export TRELLISMX_PROFILE=1214
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/run-ds41-trellismx.sh" "$@"
