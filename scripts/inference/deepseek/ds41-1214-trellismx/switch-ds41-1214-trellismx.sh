#!/usr/bin/env bash
# Safely start/stop the DeepSeek-V4.1-Flash-1214 TrellisMX Flare TP2 profile: the 1017
# profile's switch (deepseek/ds41-trellismx/switch-ds41-trellismx.sh, the Hyperflare
# transaction) serving this package. It idle-gates and stops whatever serves, launches at
# restart=no, accepts only a boot that serves deepseek-v4.1-flash-1214-trellismx-tp2 and
# decodes, then promotes it to unless-stopped; on any failure it restores what ran before.
#
#   switch-ds41-1214-trellismx.sh {status|start|stop}
#   PCIE_PERF_CHECK=bypass switch-ds41-1214-trellismx.sh start     desktop (relaxed ordering off)
#
# Not a switch-primary.sh primary (yet): after `stop`, bring the primary back with
# switch-primary.sh <primary>.
set -euo pipefail
export TRELLISMX_PROFILE=1214
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/switch-ds41-trellismx.sh" "$@"
