#!/usr/bin/env bash
# jcartu's WARMIND-1214 PAIR8K 2.60 bpw DUO (v4.0) on Flare 0.7.9, gb202-tp2-dcp2: the shared
# TrellisMX run script (deepseek/ds41-trellismx/run-ds41-trellismx.sh) serving this package. The
# package, the trust pins, the runtime image and its environment, the deployment, the card's
# arguments and slot count (8 of 16), the names and the root are the DUO's (pins.sh here); every knob
# (MAX_CONCURRENCY, EMBEDDING_TABLES, ROW_CACHE, PREFIX_CACHE, SCHEDULER, PCIE_PERF_CHECK) and the
# workstation gates are shared. Same modes:
#
#   run-ds41-1214-duo.sh --preflight | --identity | [--launch]
#
# Requests choose the model: no core_parameters (or steering_scale 0.0) is stock 1214,
# {"core_parameters": {"steering_scale": 1.0}} is WARMIND-1214 (warmind-duo-proxy on :8002 adds it).
set -euo pipefail
export TRELLISMX_PROFILE=duo
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/run-ds41-trellismx.sh" "$@"
