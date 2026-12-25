#!/usr/bin/env bash
# Safely start/stop the WARMIND-1214 PAIR8K 2.60 bpw DUO (v4.0) profile: the shared TrellisMX switch
# (deepseek/ds41-trellismx/switch-ds41-trellismx.sh, the Hyperflare transaction) serving this
# package. It idle-gates and stops whatever serves, launches at restart=no, accepts only a boot
# that serves deepseek-v4.1-flash-1214-duo-tp2 and decodes, then promotes it to unless-stopped;
# on any failure it restores what ran before.
#
#   switch-ds41-1214-duo.sh {status|start|stop}
#
# switch-primary.sh runs it for both DUO primaries (duo, duo-warmind: one container), and its
# existence is what lets them past their preflight.
set -euo pipefail
export TRELLISMX_PROFILE=duo
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../ds41-trellismx/switch-ds41-trellismx.sh" "$@"
