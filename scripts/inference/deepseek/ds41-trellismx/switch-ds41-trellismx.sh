#!/usr/bin/env bash
# Safely start/stop a Flare profile: the package TRELLISMX_PROFILE selects (select-pins.sh), set
# by each profile's own wrapper. The transaction is shared/hyperflare-switch.sh's: preflight,
# idle-gate and stop whatever serves, launch at restart=no, accept only a boot that
# is healthy, authenticated, serves exactly the pinned model id,
# decodes the asked-for word and shows on the :8011 bridge, then promote to
# unless-stopped; on any failure restore the profile set that ran before.
#
#   switch-ds41-trellismx.sh {status|start|stop}
#   PCIE_PERF_CHECK=bypass switch-ds41-trellismx.sh start     desktop (relaxed ordering off)
#   SCHEDULER=throughput PREFIX_CACHE=24G … start             another launch: --identity
#                                                             differs, so it relaunches
#
# switch-primary.sh runs `start` through a profile's wrapper at the defaults with
# PCIE_PERF_CHECK=bypass, and `stop` when it leaves that primary. It knows a primary by its
# container, so a launch with other knobs set here still counts as that primary (asking for it is
# then a no-op); return to the primary's launch with `PCIE_PERF_CHECK=bypass … start` on the
# wrapper and no other knob set.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# The package's pins, by TRELLISMX_PROFILE, exported so the run script below serves the same one.
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/select-pins.sh
source "$SCRIPT_DIR/select-pins.sh"
# shellcheck source=scripts/inference/shared/hyperflare-switch.sh
source "$SCRIPT_DIR/../../shared/hyperflare-switch.sh"

TARGET="$TRELLISMX_CONTAINER"
EXPECTED_MODEL="$TRELLISMX_SERVED"
RUN="$SCRIPT_DIR/run-ds41-trellismx.sh"
BOOT_RECEIPT="${BOOT_RECEIPT:-$HOME/.local/state/ds41/$TRELLISMX_BOOT_RECEIPT_NAME}"
PROFILE_LABEL="$TRELLISMX_PROFILE_LABEL"
MODE="${1:-status}"

if ! (return 0 2>/dev/null); then
  hyperflare_switch_main
fi
