#!/usr/bin/env bash
# jcartu's WARMIND-1214 TrellisMX 2.35 bpw DUO on Flare 0.7.5, TP2: the shared TrellisMX run
# script (deepseek/ds41-trellismx/run-ds41-trellismx.sh) serving this package. The package, the
# trust pins, the runtime image and its environment, the names and the root are WARMIND's
# (pins.sh here); the card's serving settings, every knob (MAX_CONCURRENCY, EMBEDDING_TABLES,
# ROW_CACHE, PREFIX_CACHE, SCHEDULER, PCIE_PERF_CHECK) and the workstation gates are shared.
# Same modes:
#
#   run-ds41-1214-warmind.sh --preflight | --identity | [--launch]
#
# Requests choose the model: no core_parameters (or steering_scale 0.0) is stock 1214,
# {"core_parameters": {"steering_scale": 1.0}} is WARMIND-1214.
#
# Runbook: scripts/inference/runbooks/ds41-1214-warmind-flare-runbook-2026-12-17.md
set -euo pipefail
export TRELLISMX_PROFILE=warmind
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/run-ds41-trellismx.sh" "$@"
