#!/usr/bin/env bash
# jcartu's WARMIND Muse-Glimmer-1.5-30B NVFP4 DUO on Flare 0.7.9, gb202-tp1 on GPU 0: the shared
# Flare run script (deepseek/ds41-trellismx/run-ds41-trellismx.sh) serving this package. The
# package, the trust pins, the runtime image, the card it runs on, the slot count, the names and
# the root are pins.sh's here; every knob and the workstation gates are shared, except that Glimmer
# has no Engram tables (EMBEDDING_TABLES takes only none, ROW_CACHE only 0G). Same modes:
#
#   run-muse-glimmer-duo.sh --preflight | --identity | [--launch]
#
# Requests choose the model: no core_parameters (or steering_scale 0.0) is stock Glimmer,
# {"core_parameters": {"steering_scale": 1.0}} is WARMIND (warmind-duo-proxy on :8002 adds it).
set -euo pipefail
export TRELLISMX_PROFILE=glimmer
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../../deepseek/ds41-trellismx/run-ds41-trellismx.sh" "$@"
