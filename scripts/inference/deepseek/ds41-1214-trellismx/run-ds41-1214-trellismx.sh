#!/usr/bin/env bash
# DeepSeek-V4.1-Flash-1214 BVT v4.1 HYB-E4M3 2.54 bpw on Flare 0.8.0, TP2 DCP=2: the shared
# Flare run script (deepseek/ds41-trellismx/run-ds41-trellismx.sh) serving this package. Trust
# pins, host budgets, knobs (MAX_CONCURRENCY, EMBEDDING_TABLES, ROW_CACHE, PREFIX_CACHE,
# SCHEDULER, PCIE_PERF_CHECK) and workstation gates are shared; pins.sh pins the package, Flare
# 0.8.0 runtime, deployment, 16-slot default concurrency, names and root. Same modes:
#
#   run-ds41-1214-trellismx.sh --preflight | --identity | [--launch]
#
# Runbook: scripts/inference/runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md (*BVT v4.1*)
set -euo pipefail
export TRELLISMX_PROFILE=1214
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/run-ds41-trellismx.sh" "$@"
