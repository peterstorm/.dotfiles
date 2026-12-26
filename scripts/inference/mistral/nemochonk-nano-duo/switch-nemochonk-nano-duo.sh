#!/usr/bin/env bash
# Safely start/stop the WARMIND NemoChonk Nano-95B DUO (v3.5.1) profile: the shared Flare switch
# (deepseek/ds41-trellismx/switch-ds41-trellismx.sh) serving this package. It idle-gates and stops
# whatever serves, launches at restart=no, accepts only a boot that serves
# nemochonk-nano-95b-duo-tp1 and decodes, then promotes it to unless-stopped; on any failure it
# restores what ran before.
#
#   switch-nemochonk-nano-duo.sh {status|start|stop}
#
# switch-primary.sh runs it for both Nano primaries (nano, nano-warmind: one container), and its
# existence is what lets them past their preflight.
set -euo pipefail
export TRELLISMX_PROFILE=nano
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../../deepseek/ds41-trellismx/switch-ds41-trellismx.sh" "$@"
