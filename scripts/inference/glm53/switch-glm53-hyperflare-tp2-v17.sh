#!/usr/bin/env bash
# Safely start/stop GLM-5.3 v17 on Hyperflare TP2 (upstream Hyperflare +
# hyperflare-recipes PR #55 + FlashInfer PR #151), the `glm` and `uncensored`
# primaries since 2026-12-01. PREFILL picks the
# core (pipelined, default; rowshard; or the baseline control) and is exported to
# the run script. The transaction is v16's (hyperflare-switch.sh): launch at restart=no,
# accept only a boot that is healthy, authenticated, serves exactly the v17 id,
# decodes the asked-for word and shows on the :8011 bridge, then promote; on any
# failure restore whatever profile set ran before (normally a primary).
#
#   switch-glm53-hyperflare-tp2-v17.sh {status|start|stop}
#   PREFILL=baseline switch-glm53-hyperflare-tp2-v17.sh start
#   VARIANT=uncensored switch-glm53-hyperflare-tp2-v17.sh start
# VARIANT (v16, default, or uncensored) picks the checkpoint's core, and with it
# the container and served id; it is exported to the run script with PREFILL.
#
# switch-primary.sh starts it with PREFILL=pipelined PCIE_PERF_CHECK=bypass. Another
# mode (PREFILL=baseline or rowshard) is a test run in the same container, which
# switch-primary still reads as its primary (`switch-primary.sh glm` is then a no-op), so
# return by restarting it here with the primary's settings; the --identity labels differ
# and the switch relaunches:
#   PREFILL=pipelined PCIE_PERF_CHECK=bypass switch-glm53-hyperflare-tp2-v17.sh start
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../shared/inference-profile-catalog.sh"
# shellcheck source=scripts/inference/glm53/glm53-v17-hyperflare/pins.sh
source "$SCRIPT_DIR/glm53-v17-hyperflare/pins.sh"
# shellcheck source=scripts/inference/glm53/hyperflare-switch.sh
source "$SCRIPT_DIR/hyperflare-switch.sh"

# Exported: the run script this starts must serve the same core.
VARIANT="$(v17_resolve_variant "${VARIANT:-v16}")" || exit 2
PREFILL="$(v17_resolve_prefill "${PREFILL:-pipelined}")" || exit 2
export VARIANT PREFILL
PROFILE="$(v17_profile "$VARIANT" "$PREFILL")"
TARGET="$(v17_variant_container "$VARIANT")"
EXPECTED_MODEL="$(v17_variant_served "$VARIANT")"
RUN="$SCRIPT_DIR/run-glm53-flash-hyperflare-tp2-v17.sh"
BOOT_RECEIPT="${BOOT_RECEIPT:-$HOME/.local/state/glm53/flash-hyperflare-tp2-v17-$PROFILE-boot-receipt.txt}"
PROFILE_LABEL="v17-$PROFILE"
MODE="${1:-status}"

if ! (return 0 2>/dev/null); then
  hyperflare_switch_main
fi
