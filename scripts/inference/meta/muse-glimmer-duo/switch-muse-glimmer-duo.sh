#!/usr/bin/env bash
# Safely start/stop the WARMIND Muse-Glimmer-1.5-30B NVFP4 DUO profile: the shared Flare switch
# (deepseek/ds41-trellismx/switch-ds41-trellismx.sh) serving this package. It idle-gates and stops
# whatever serves, launches at restart=no, accepts only a boot that serves
# muse-glimmer-1.5-30b-duo-tp1 and decodes, then promotes it to unless-stopped; on any failure it
# restores what ran before.
#
#   switch-muse-glimmer-duo.sh {status|start|stop}
#
# switch-primary.sh runs it for both Glimmer primaries (glimmer, glimmer-warmind: one container), and its
# existence is what lets them past their preflight.
set -euo pipefail
export TRELLISMX_PROFILE=glimmer
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../../deepseek/ds41-trellismx/switch-ds41-trellismx.sh" "$@"
