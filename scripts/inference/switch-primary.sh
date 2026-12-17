#!/usr/bin/env bash
# Switch desktop's primary model. The primaries are five served models on three
# engines, one engine on both GPUs at a time:
#   glm                glm-5.3-flash-hyperflare-tp2-v18             NVIDIA Hyperflare v18  (glm53/switch-glm53-hyperflare-tp2-v18.sh, VARIANT=v16: nvidia's FP4-Local)
#   uncensored         glm-5.3-flash-hyperflare-tp2-v18-uncensored  NVIDIA Hyperflare v18  (same switcher, VARIANT=uncensored: dealignai's UNCENSORED build in v16's storage)
#   deepseek           deepseek-v4.1-flash-1214-trellismx-tp2       Flare 0.7.5  (deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh: 1214's 2.35 bpw TrellisMX package)
#   deepseek-1214      deepseek-v4.1-flash-1214-native              ds4-native + Maya  (deepseek/ds41-1214-native/run-ds41-1214-native.sh: built from 1214's own Checkpoint)
#   warmind            warmind-1214-native                          ds4-native + Maya  (same launcher, WEIGHTS=warmind: jcartu's WARMIND-1214 Backbone)
#
# The GLM pair moved from v16 (the AzallazA fork) to v17 (upstream Hyperflare v0.5.0, pipelined
# prefill) on 2026-12-01, and to v18 (Hyperflare v0.7.2, every core exported with the NVFP4 MTP
# draft quantization) on 2026-12-08. v16's and v17's switchers remain as catalog profiles, but
# their exported cores were deleted on 2026-12-14, so they start again only after a new export
# (INDEX.md). The GLM-5.3 full primaries on ds4-native (glm-native,
# uncensored-native, cyber-native) were retired on 2026-12-08 with their model stores.
# TrellisMX joined on 2026-12-13 after the paired task bench found no quality gap to
# `deepseek` at 0.21x its wall-clock per task (its runbook, ds41-trellismx-flare-runbook).
# DeepSeek-V4.1-Flash-1214 joined on 2026-12-15 as deepseek-1214, in its own container on
# ds4-native (ds41-1214-native-runbook). On 2026-12-16 every 1017 primary retired (warmind, the
# 1017 native deepseek, the 1017 TrellisMX trellis): `deepseek` is now 1214's TrellisMX package
# on Flare (ds41-1214-trellismx-flare-runbook). Their launchers stay as catalog profiles: one
# that holds the GPUs is refused like any other, so stop it by hand before switching.
# `warmind` came back on 2026-12-17 as 1214's own derivative, WARMIND-1214: deepseek-1214's
# launcher with jcartu's Backbone (WEIGHTS=warmind), in its own container, toggling with
# deepseek-1214 as the 1017 pair did.
#
# Usage: switch-primary.sh [toggle|PRIMARY|status]   (default: toggle)
#   toggle    stock <-> uncensored on the engine that serves: GLM <-> uncensored (Hyperflare),
#             deepseek-1214 <-> warmind (ds4-native); refused on `deepseek` (Flare), which has no
#             uncensored build; with nothing running, bring back whichever primary stopped last
#   PRIMARY   glm, uncensored, deepseek, deepseek-1214 or warmind: make that one the primary (no-op
#             if it already is)
#   status    what serves now, and what toggle would do
#
# Run anywhere: off desktop it re-runs itself there over ssh. Each engine keeps
# its own launcher, gates, acceptance and rollback; this script only decides
# (primary_decide, pure, tests/switch-primary-unit.sh) and sequences them. A
# cutover first requires :8000 to be idle, and a failed start brings the previous
# primary back. Every engine answers any model id, so a pi session pinned to one
# id keeps working after a switch with that entry's limits; the script prints
# the id that matches what now serves.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GLM_CONTAINER="glm53-flash-hyperflare-tp2-v18"
UNCENSORED_CONTAINER="glm53-flash-hyperflare-tp2-v18-uncensored"
DEEPSEEK_CONTAINER="ds41-1214-flash-trellismx-tp2"
DS41_1214_CONTAINER="ds41-1214-native"
WARMIND_CONTAINER="ds41-1214-warmind-native"
# Every container that can be a primary; the catalog's other profiles are foreign to the switcher.
PRIMARY_CONTAINERS=("$GLM_CONTAINER" "$UNCENSORED_CONTAINER" "$DEEPSEEK_CONTAINER" "$DS41_1214_CONTAINER" "$WARMIND_CONTAINER")
# The Hyperflare primaries share one switcher; it serves the variant it is given.
GLM_SWITCH="$SCRIPT_DIR/glm53/switch-glm53-hyperflare-tp2-v18.sh"
DEEPSEEK_SWITCH="$SCRIPT_DIR/deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh"
DS41_1214_RUN="$SCRIPT_DIR/deepseek/ds41-1214-native/run-ds41-1214-native.sh"
SERVING_HOST="desktop"

# --- functional core -------------------------------------------------------

# served model id -> primary name, and back. Unknown ids map to nothing.
primary_of_served() {
  case "$1" in
    glm-5.3-flash-hyperflare-tp2-v18) echo glm ;;
    glm-5.3-flash-hyperflare-tp2-v18-uncensored) echo uncensored ;;
    deepseek-v4.1-flash-1214-trellismx-tp2) echo deepseek ;;
    deepseek-v4.1-flash-1214-native) echo deepseek-1214 ;;
    warmind-1214-native) echo warmind ;;
    *) echo "" ;;
  esac
}
served_of_primary() {
  case "$1" in
    glm) echo glm-5.3-flash-hyperflare-tp2-v18 ;;
    uncensored) echo glm-5.3-flash-hyperflare-tp2-v18-uncensored ;;
    deepseek) echo deepseek-v4.1-flash-1214-trellismx-tp2 ;;
    deepseek-1214) echo deepseek-v4.1-flash-1214-native ;;
    warmind) echo warmind-1214-native ;;
  esac
}

# Whether a name is a primary: the one list every decision below checks against.
PRIMARY_NAMES="glm, uncensored, deepseek, deepseek-1214 or warmind"
is_primary() {
  case "$1" in
    glm | uncensored | deepseek | deepseek-1214 | warmind) return 0 ;;
    *) return 1 ;;
  esac
}

# The Hyperflare variant a Hyperflare primary serves (hyperflare-variants.sh names it; v18's
# pins.sh derives its container and id); empty for the others.
variant_of_primary() {
  case "$1" in
    glm) echo v16 ;;
    uncensored) echo uncensored ;;
  esac
}

# A primary's counterpart: the same model on the same engine, stock <-> uncensored (dealignai's
# GLM builds, jcartu's WARMIND). Toggle's whole graph (operator choice, 2026-11-19; the 1017
# WARMIND pair retired on 2026-12-16, the 1214 one joined on 2026-12-17). Empty for `deepseek`
# (Flare), which has no uncensored build, and for what is not a primary.
counterpart_of() {
  case "$1" in
    glm) echo uncensored ;;
    uncensored) echo glm ;;
    deepseek-1214) echo warmind ;;
    warmind) echo deepseek-1214 ;;
  esac
}

# primary_decide REQUEST ACTIVE LAST -> exactly one line:
#   start:<primary> | noop:<primary> | error:<reason>
#   REQUEST    toggle | <primary>
#   ACTIVE     <primary> | none | multiple | other:<container>
#   LAST       <primary> | none   (the primary that stopped most recently)
# Toggle goes to the active primary's counterpart, so it stays on the engine that serves and
# two toggles return to where they began; a primary without one refuses it; with nothing active
# it brings back LAST. Total over its inputs: every combination yields one of the three forms.
primary_decide() {
  local request="$1" active="$2" last="$3"
  case "$active" in
    multiple) echo "error:more than one primary is running; stop all but one by hand"; return ;;
    other:*) echo "error:${active#other:} holds the GPUs; stop it before switching primaries"; return ;;
    none) ;;
    *) is_primary "$active" || { echo "error:unknown active state '$active'"; return; } ;;
  esac
  if [ "$request" = toggle ]; then
    if [ "$active" = none ]; then
      if is_primary "$last"; then
        echo "start:$last"
      else
        echo "error:nothing serves and no primary has run yet; name one: $PRIMARY_NAMES"
      fi
      return
    fi
    local counterpart
    counterpart="$(counterpart_of "$active")"
    if [ -n "$counterpart" ]; then
      echo "start:$counterpart"
    else
      echo "error:$active has no uncensored counterpart on its engine to toggle to; name one: $PRIMARY_NAMES"
    fi
  elif is_primary "$request"; then
    if [ "$active" = "$request" ]; then echo "noop:$request"; else echo "start:$request"; fi
  else
    echo "error:unknown request '$request' (toggle, $PRIMARY_NAMES, or status)"
  fi
}

# --- imperative shell ------------------------------------------------------

die() { echo "error: $*" >&2; exit 1; }

container_label() {
  docker inspect --format "{{ index .Config.Labels \"$2\" }}" "$1" 2>/dev/null || true
}

finished_at() {
  docker inspect --format '{{.State.FinishedAt}}' "$1" 2>/dev/null || echo "0001-01-01T00:00:00Z"
}

# ACTIVE, from the containers themselves.
read_active() {
  local container status primary live=()
  for container in "${PRIMARY_CONTAINERS[@]}"; do
    status=0
    inference_container_running "$container" || status=$?
    # 0 running, 1 stopped/absent, anything else an inspection failure: fail closed.
    case "$status" in
      0) live+=("$container") ;;
      1) ;;
      *) die "cannot inspect the primary containers" ;;
    esac
  done
  if [ "${#live[@]}" -gt 1 ]; then echo multiple; return; fi
  if [ "${#live[@]}" -eq 1 ]; then
    primary="$(primary_of_container "${live[0]}")"
    echo "${primary:-other:${live[0]} (unrecognised served model)}"
    return
  fi
  for container in "${INFERENCE_PROFILE_CONTAINERS[@]}"; do
    status=0
    inference_container_running "$container" || status=$?
    [ "$status" = 0 ] && { echo "other:$container"; return; }
    [ "$status" = 1 ] || die "cannot inspect $container"
  done
  echo none
}

# The primary a primary container serves: one fixed primary per container.
primary_of_container() {
  case "$1" in
    "$GLM_CONTAINER") echo glm ;;
    "$UNCENSORED_CONTAINER") echo uncensored ;;
    "$DEEPSEEK_CONTAINER") echo deepseek ;;
    "$DS41_1214_CONTAINER") echo deepseek-1214 ;;
    "$WARMIND_CONTAINER") echo warmind ;;
  esac
}

# LAST: of the primary containers that exist, the one that stopped most recently
# (RFC 3339 UTC timestamps sort lexically).
read_last() {
  local container stopped_at newest="" newest_at="0001-01-01T00:00:00Z"
  for container in "${PRIMARY_CONTAINERS[@]}"; do
    stopped_at="$(finished_at "$container")"
    if [[ "$stopped_at" > "$newest_at" ]]; then newest="$container"; newest_at="$stopped_at"; fi
  done
  [ -n "$newest" ] || { echo none; return; }
  primary_of_container "$newest"
}

# Returns 1 (does not exit) so the rollback path can still run after a timeout.
# Only a numeric reading can prove the GPUs free: a failed or empty nvidia-smi
# keeps polling (callers run this with errexit suppressed, where an empty value
# would otherwise compare as 0 MiB).
GPU_FREE_TIMEOUT_SECONDS="${GPU_FREE_TIMEOUT_SECONDS:-90}"
GPU_POLL_SECONDS="${GPU_POLL_SECONDS:-3}"
wait_for_free_gpus() {
  local deadline=$((SECONDS + GPU_FREE_TIMEOUT_SECONDS)) used last="no reading"
  while ((SECONDS < deadline)); do
    used="$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits 2>/dev/null | sort -n | tail -1 | tr -d ' ')" || used=""
    if [[ "$used" =~ ^[0-9]+$ ]]; then
      ((used <= 1024)) && return 0
      last="${used} MiB in use"
    else
      last="nvidia-smi gave no reading"
    fi
    sleep "$GPU_POLL_SECONDS"
  done
  echo "error: GPUs not free within ${GPU_FREE_TIMEOUT_SECONDS} s after stopping the previous primary (${last})" >&2
  return 1
}

# What a Hyperflare primary serves beyond its variant, fixed here so nothing inherited from the
# caller's environment can pick it: the pipelined core (the default mode, and the only one
# exported at the current pins), with the PCIe performance preflight bypassed. Desktop fails one
# of `flare doctor`'s checks (NVreg_EnablePCIERelaxedOrderingMode=0); v16 ran at the same
# setting and every v17 number was measured with the bypass (v17 runbook, "PCIe performance
# preflight"). The container carries the choice as a label.
HYPERFLARE_PREFILL=pipelined
HYPERFLARE_PCIE_PERF_CHECK=bypass

# deepseek (1214's TrellisMX on Flare) serves at its launcher's defaults (8 slots, disk Engram
# tables, 32G row cache, 16G prefix cache, balanced scheduler, the package's own dataset), with
# the same PCIe bypass as
# Hyperflare: its knobs are cleared, so none inherited from the caller's environment can
# change what the primary is (TRELLISMX_PROFILE included, though the 1214 switch sets its own).
# The switcher gates, quiesces, accepts and rolls back by itself.
TRELLISMX_ENV=(-u MAX_CONCURRENCY -u EMBEDDING_TABLES -u ROW_CACHE -u PREFIX_CACHE -u SCHEDULER -u TRELLISMX_ROOT
  -u TRELLISMX_PROFILE "PCIE_PERF_CHECK=$HYPERFLARE_PCIE_PERF_CHECK")

stop_primary() {
  case "$1" in
    glm | uncensored)
      VARIANT="$(variant_of_primary "$1")" PREFILL="$HYPERFLARE_PREFILL" PCIE_PERF_CHECK="$HYPERFLARE_PCIE_PERF_CHECK" \
        "$GLM_SWITCH" stop ;;
    deepseek) env "${TRELLISMX_ENV[@]}" "$DEEPSEEK_SWITCH" stop ;;
    # The 1214 launcher serves both ds4-native primaries: WEIGHTS is always explicit, so none
    # inherited from the caller's environment can pick the other container or Backbone.
    deepseek-1214) WEIGHTS=deepseek "$DS41_1214_RUN" --stop ;;
    warmind) WEIGHTS=warmind "$DS41_1214_RUN" --stop ;;
    none) ;;
  esac
}

start_primary() {
  case "$1" in
    # The Hyperflare switcher quiesces whatever serves (idle-gated) and restores it if
    # the variant's acceptance fails. VARIANT, PREFILL and PCIE_PERF_CHECK are always
    # explicit, so none inherited from the caller's environment can pick the wrong core.
    glm | uncensored)
      VARIANT="$(variant_of_primary "$1")" PREFILL="$HYPERFLARE_PREFILL" PCIE_PERF_CHECK="$HYPERFLARE_PCIE_PERF_CHECK" \
        "$GLM_SWITCH" start ;;
    deepseek) env "${TRELLISMX_ENV[@]}" "$DEEPSEEK_SWITCH" start ;;
    deepseek-1214) WEIGHTS=deepseek "$DS41_1214_RUN" --launch ;;
    warmind) WEIGHTS=warmind "$DS41_1214_RUN" --launch ;;
  esac
}

# A ds4-native target's own preflight (every pin and build mark, no GPU). switch_to runs it before
# the idle gate and the stop, so a target that cannot start (its Backbone not built, a file missing)
# is refused while the current primary keeps serving, rather than stopped and then restored.
preflight_primary() {
  case "$1" in
    deepseek-1214) WEIGHTS=deepseek "$DS41_1214_RUN" --preflight ;;
    warmind) WEIGHTS=warmind "$DS41_1214_RUN" --preflight ;;
  esac
}

# report PRIMARY [noop]: the one report format callers parse (pi's /switch reads
# the PRIMARY line, and the no-op line when nothing had to change).
report() {
  local primary="$1" served
  served="$(served_of_primary "$primary")"
  [ -n "$served" ] || { echo "error: no served id for primary '$primary'" >&2; return 1; }
  echo "PRIMARY: $primary ($served on :8000)"
  echo "pi:      pi --model desktop-vllm/$served"
  if [ "${2:-}" = noop ]; then echo "(already the primary; nothing to do)"; fi
}

# Returns non-zero on failure (main exits), so the sequencing is testable with
# stubbed effects (tests/switch-primary-unit.sh).
switch_to() {
  local target="$1" active="$2"
  case "$target" in
    glm | uncensored | deepseek)
      # The Hyperflare and TrellisMX switchers gate, quiesce, accept and roll back by themselves.
      start_primary "$target" || return 1
      report "$target" || return 1
      return 0
      ;;
  esac
  # To a ds4-native primary: its preflight, then gate on idle, stop what serves, launch, and on
  # failure bring the previous primary back with its own launcher.
  preflight_primary "$target" >/dev/null || { echo "error: $target fails its preflight; $active keeps serving" >&2; return 1; }
  if [ "$active" != none ]; then
    inference_require_idle_endpoint || return 1
  fi
  stop_primary "$active" || { echo "error: could not stop $active; nothing was started" >&2; return 1; }
  if ! wait_for_free_gpus || ! start_primary "$target"; then
    echo "error: $target failed to start; restoring $active" >&2
    if [ "$active" != none ]; then
      wait_for_free_gpus || true
      start_primary "$active" || echo "error: rollback to $active failed too; nothing serves" >&2
    fi
    return 1
  fi
  report "$target"
}

# run_request REQUEST: read the containers, decide, act. Returns non-zero on
# failure; split from main (host re-exec and sourcing) so tests can drive it
# with stubbed state (tests/switch-primary-unit.sh).
run_request() {
  local request="$1" active last decision
  active="$(read_active)" || return 1
  last="$(read_last)" || return 1
  if [ "$request" = status ]; then
    local suffix=""
    if is_primary "$active"; then suffix=" ($(served_of_primary "$active"))"; fi
    echo "active:     $active$suffix"
    echo "last:       $last"
    echo "toggle ->   $(primary_decide toggle "$active" "$last")"
    return 0
  fi

  decision="$(primary_decide "$request" "$active" "$last")"
  case "$decision" in
    noop:*) report "${decision#noop:}" noop ;;
    start:*) echo "switching: $active -> ${decision#start:}"; switch_to "${decision#start:}" "$active" ;;
    error:*) echo "error: ${decision#error:}" >&2; return 1 ;;
    *) echo "error: internal: unexpected decision '$decision'" >&2; return 1 ;;
  esac
}

main() {
  local request="${1:-toggle}"
  if [ "$(hostname)" != "$SERVING_HOST" ]; then
    # A scalar flag, not an array: macOS bash 3.2 treats "${empty[@]}" as an
    # unbound variable under `set -u`, which broke /switch whenever stdin was
    # not a terminal. ${force_tty:+-t} expands to zero or one word on any bash.
    local force_tty=""
    [ -t 0 ] && force_tty=1
    # shellcheck disable=SC2086 # intentional: the flag is either empty or -t
    exec ssh ${force_tty:+-t} "$SERVING_HOST" "\$HOME/.dotfiles/scripts/inference/switch-primary.sh $(printf '%q ' "$@")"
  fi
  # shellcheck source=scripts/inference/shared/inference-api-key.sh
  source "$SCRIPT_DIR/shared/inference-api-key.sh"
  # shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
  source "$SCRIPT_DIR/shared/inference-profile-catalog.sh"
  run_request "$request" || exit 1
}

# Run only when executed, never when sourced: `return` succeeds only in a sourced
# file, whatever $0 is (`bash -c 'source script' script` sets $0 to the script).
if ! (return 0 2>/dev/null); then
  main "$@"
fi
