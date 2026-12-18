#!/usr/bin/env bash
# Unit tests for switch-primary.sh's functional core (primary_decide and the
# served-id mapping). Pure: sources the script without running main, so no
# Docker, GPU or ssh. Exhaustive over the input space rather than examples:
# every (request, active, last) combination is checked against the properties
# the switcher relies on.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/switch-primary.sh
source "$ROOT/scripts/inference/switch-primary.sh"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

PRIMARIES=(glm uncensored deepseek deepseek-1214 warmind duo duo-warmind)
PRIMARY_RE='(glm|uncensored|deepseek|deepseek-1214|warmind|duo|duo-warmind)'
# The DUO pair: one container serving stock (:8000) and WARMIND (:8002) at once.
is_duo() { [ "$1" = duo ] || [ "$1" = duo-warmind ]; }
# Retired names, no longer primaries: the GLM-5.3 full primaries (2026-12-08, with their model
# stores) and the 1017 primaries (2026-12-16: TrellisMX's `trellis`, whose 1214 successor is now
# `deepseek`). `warmind` retired with 1017 and came back on 2026-12-17 as WARMIND-1214, so it is a
# primary again. The exhaustive loops below keep proving the retired stay retired.
RETIRED=(glm-native uncensored-native cyber-native trellis)
# The retired 1017 containers stay catalog profiles (their launchers remain): never primaries.
RETIRED_1017_CONTAINERS=(ds41-1017-native ds41-flash-trellismx-tp2)
REQUESTS=("${PRIMARIES[@]}" "${RETIRED[@]}" toggle bogus "")
ACTIVES=("${PRIMARIES[@]}" "${RETIRED[@]}" none multiple other:qwen38-27b-bf16 weird "")
LASTS=("${PRIMARIES[@]}" "${RETIRED[@]}" none "")
engine() {
  case "$1" in
    glm | uncensored) echo hyperflare ;;
    deepseek | duo | duo-warmind) echo flare ;;
    deepseek-1214 | warmind) echo ds4-native ;;
    *) echo none ;;
  esac
}
# The model release a primary serves (a dealigned build counts as the release it was made from).
model() {
  case "$1" in
    glm | uncensored) echo glm-5.3-flash ;;
    deepseek | deepseek-1214 | warmind | duo | duo-warmind) echo ds41-1214 ;;
    *) echo none ;;
  esac
}
# Whether a primary is its model's stock release or a dealigned build (dealignai's GLM, jcartu's
# WARMIND, by weights or by steering).
alignment() {
  case "$1" in
    glm | deepseek | deepseek-1214 | duo) echo stock ;;
    uncensored | warmind | duo-warmind) echo uncensored ;;
    *) echo none ;;
  esac
}
# Whether another primary, in another container, serves the same model release on the same engine
# with the other alignment: only then can toggle go anywhere. deepseek-1214 and warmind are 1214 on
# ds4-native, stock and abliterated; `deepseek` is stock 1214 alone on Flare. The DUO pair is both
# alignments in one container: nothing to toggle on desktop (primary_decide refuses it).
has_pair() {
  local q
  is_duo "$1" && return 1
  for q in "${PRIMARIES[@]}"; do
    is_duo "$q" && continue
    [ "$q" != "$1" ] && [ "$(engine "$q")" = "$(engine "$1")" ] && [ "$(model "$q")" = "$(model "$1")" ] &&
      [ "$(alignment "$q")" != "$(alignment "$1")" ] && return 0
  done
  return 1
}

for request in "${REQUESTS[@]}"; do
  for active in "${ACTIVES[@]}"; do
    for last in "${LASTS[@]}"; do
      d="$(primary_decide "$request" "$active" "$last")"
      ctx="request='$request' active='$active' last='$last' -> '$d'"
      # Totality: exactly one well-formed line.
      check "total: $ctx" '[[ "$d" =~ ^(start:${PRIMARY_RE}|noop:${PRIMARY_RE}|error:.+)$ ]]'
      # Never "start" what already serves.
      check "no self-start: $ctx" '[ "$d" != "start:$active" ]'
      # More than one primary, or a foreign profile, on the GPUs is always refused.
      if [ "$active" = multiple ] || [[ "$active" == other:* ]]; then
        check "refuse foreign/multiple: $ctx" '[[ "$d" == error:* ]]'
      fi
      if [[ "$active" =~ ^${PRIMARY_RE}$ ]] || [ "$active" = none ]; then
        case "$request" in
          glm | uncensored | deepseek | deepseek-1214 | warmind | duo | duo-warmind)
            # An explicit request lands on exactly that primary.
            check "explicit: $ctx" '[ "$d" = "noop:$request" ] || [ "$d" = "start:$request" ]'
            check "noop iff already: $ctx" '[ "$active" != "$request" ] || [ "$d" = "noop:$request" ]'
            # Either DUO primary while the DUO container serves: already served, nothing to start.
            if is_duo "$active" && is_duo "$request"; then
              check "the DUO pair never starts the other: $ctx" '[ "$d" = "noop:$request" ]'
            elif [ "$active" != "$request" ]; then
              check "another container starts: $ctx" '[ "$d" = "start:$request" ]'
            fi
            ;;
          toggle)
            if is_duo "$active"; then
              # Which DUO model a client uses is the client's state: desktop refuses, naming both.
              check "toggle on DUO is refused, naming the pair: $ctx" \
                '[[ "$d" == error:* ]] && [[ "$d" == *"name duo or duo-warmind" ]]'
            elif [ "$active" != none ] && has_pair "$active"; then
              # Toggle stays on the engine that serves and flips stock <-> uncensored: the counterpart.
              check "toggle stays on its engine: $ctx" \
                '[[ "$d" == start:* ]] && [ "$(engine "${d#start:}")" = "$(engine "$active")" ]'
              check "toggle stays on its model release: $ctx" '[ "$(model "${d#start:}")" = "$(model "$active")" ]'
              check "toggle flips stock/uncensored: $ctx" '[ "$(alignment "${d#start:}")" != "$(alignment "$active")" ]'
            elif [ "$active" != none ]; then
              # A primary with no counterpart has nowhere to toggle to: refused, naming what can be asked for.
              check "toggle on an unpaired primary is refused with the primaries: $ctx" \
                '[[ "$d" == error:* ]] && [[ "$d" == *"$PRIMARY_NAMES" ]]'
            fi
            if [ "$active" != none ]; then
              check "toggle ignores the last primary while one serves: $ctx" \
                '[ "$d" = "$(primary_decide toggle "$active" none)" ]'
            fi
            if [ "$active" = none ]; then
              if [[ "$last" =~ ^${PRIMARY_RE}$ ]]; then
                check "resume last: $ctx" '[ "$d" = "start:$last" ]'
              else
                check "nothing to resume: $ctx" '[[ "$d" == error:* ]]'
              fi
            fi
            ;;
          *) check "unknown request refused: $ctx" '[[ "$d" == error:* ]]' ;;
        esac
      fi
    done
  done
done

# Toggle's two pairs: GLM's stock release and its uncensored build on Hyperflare, and 1214's
# stock release and WARMIND-1214 on ds4-native.
check "toggle from GLM goes to uncensored" '[ "$(primary_decide toggle glm none)" = start:uncensored ]'
check "toggle from uncensored goes to GLM" '[ "$(primary_decide toggle uncensored none)" = start:glm ]'
check "toggle from deepseek-1214 goes to warmind" '[ "$(primary_decide toggle deepseek-1214 none)" = start:warmind ]'
check "toggle from warmind goes to deepseek-1214" '[ "$(primary_decide toggle warmind none)" = start:deepseek-1214 ]'
check "toggle from deepseek is refused: Flare serves no uncensored build" \
  '[[ "$(primary_decide toggle deepseek none)" == "error:deepseek has no uncensored counterpart"* ]]'
# An involution where it is defined: two toggles return to where they began.
for p in "${PRIMARIES[@]}"; do
  has_pair "$p" || continue
  first="$(primary_decide toggle "$p" none)"
  second="$(primary_decide toggle "${first#start:}" none)"
  check "toggling twice from $p returns to it ($first, $second)" '[ "$second" = "start:$p" ]'
done
# The counterpart is defined for the primaries only.
for x in "${RETIRED[@]}" none multiple other:qwen38-27b-bf16 weird ""; do
  check "no counterpart for '$x'" '[ -z "$(counterpart_of "$x")" ]'
done
# A primary is paired exactly when its engine serves both builds of its model: none is forgotten
# by the toggle graph, and none is given a counterpart on another engine or another release.
for p in "${PRIMARIES[@]}"; do
  if has_pair "$p"; then
    check "$p is paired" '[ -n "$(counterpart_of "$p")" ]'
  else
    check "$p is unpaired" '[ -z "$(counterpart_of "$p")" ]'
  fi
done
# is_primary is exactly the primaries: every retired name is not.
for p in "${PRIMARIES[@]}"; do check "is_primary $p" 'is_primary "$p"'; done
for x in "${RETIRED[@]}" none multiple toggle status glm53-native other:x ""; do check "not a primary: '$x'" '! is_primary "$x"'; done

# Sourcing must never run main, whatever $0 is: on 2026-11-14 a test sourced the
# script as `bash -c 'source "$0"; …' SCRIPT`, the old BASH_SOURCE==$0 guard
# matched, and main ssh'd to desktop with a real switch request (the idle gate
# refused it). A stub ssh/hostname first on PATH records any call.
guard_bin="$(mktemp -d)"
printf '#!/usr/bin/env bash\necho "$0 $*" >>"%s/calls"\n' "$guard_bin" >"$guard_bin/ssh"
cp "$guard_bin/ssh" "$guard_bin/hostname"
chmod +x "$guard_bin/ssh" "$guard_bin/hostname"
PATH="$guard_bin:$PATH" bash -c 'source "$0" glm' "$ROOT/scripts/inference/switch-primary.sh" >/dev/null 2>&1 || true
PATH="$guard_bin:$PATH" bash -c 'source "$1" deepseek' bash "$ROOT/scripts/inference/switch-primary.sh" >/dev/null 2>&1 || true
check "sourcing never runs main (no hostname or ssh call)" '[ ! -e "$guard_bin/calls" ]'
rm -rf "$guard_bin"

# --- report: the exact lines pi's /switch parses -----------------------------
# pi/extensions/primary-switch/switch.test.ts runs this same function's output
# through parseSwitchReport; these pin the shell side.
for primary in "${PRIMARIES[@]}"; do
  served="$(served_of_primary "$primary")"
  # duo-warmind is the proxy's port under Pi's desktop-warmind provider; every other primary :8000.
  # shellcheck disable=SC2034 # read by the check() eval strings below
  if [ "$primary" = duo-warmind ]; then port=8002 provider=desktop-warmind; else port=8000 provider=desktop-vllm; fi
  check "report $primary" \
    '[ "$(report "$primary")" = "PRIMARY: $primary ($served on :$port)"$'"'"'\n'"'"'"pi:      pi --model $provider/$served" ]'
  check "report $primary noop" '[ "$(report "$primary" noop | tail -1)" = "(already the primary; nothing to do)" ]'
done
check "report duo-warmind, exactly" \
  '[ "$(report duo-warmind)" = "PRIMARY: duo-warmind (warmind-1214-duo-tp2 on :8002)"$'"'"'\n'"'"'"pi:      pi --model desktop-warmind/warmind-1214-duo-tp2" ]'
check "report refuses an unknown primary" '! report qwen >/dev/null 2>&1'
check "report refuses a retired primary" '! report trellis >/dev/null 2>&1'

# The served-id mapping round-trips for every primary and rejects strangers.
for primary in "${PRIMARIES[@]}"; do
  check "round-trip $primary" '[ "$(primary_of_served "$(served_of_primary "$primary")")" = "$primary" ]'
done
check "unknown served id" '[ -z "$(primary_of_served qwen3.8-27b)" ]'
for retired_id in glm-5.3-native glm-5.3-uncensored-native glm-5.3-cyber-native \
  warmind-1017-native deepseek-v4.1-flash-native deepseek-v4.1-flash-trellismx-tp2; do
  check "retired served id $retired_id maps to no primary" '[ -z "$(primary_of_served "$retired_id")" ]'
done
# The two Hyperflare primaries are told apart by served id alone.
check "glm serves the v18 id" '[ "$(served_of_primary glm)" = glm-5.3-flash-hyperflare-tp2-v18 ]'
check "uncensored serves its variant's id" '[ "$(served_of_primary uncensored)" = glm-5.3-flash-hyperflare-tp2-v18-uncensored ]'
check "the uncensored variant's id is uncensored" '[ "$(primary_of_served glm-5.3-flash-hyperflare-tp2-v18-uncensored)" = uncensored ]'
check "each Hyperflare primary has its own variant" \
  '[ "$(variant_of_primary glm)" = v16 ] && [ "$(variant_of_primary uncensored)" = uncensored ] && [ -z "$(variant_of_primary deepseek)" ]'
# Each Hyperflare primary's container is the one v18's pins derive for its variant,
# and every primary is in the real profile catalog (the Hyperflare switcher quiesces only
# catalog profiles). The cyber-hybrid variants were retired on 2026-11-15: no longer a
# primary, a variant or a catalog profile.
check "Hyperflare primary containers and ids derive from v18's pins" \
  '( source "$ROOT/scripts/inference/glm53/glm53-v18-hyperflare/pins.sh"
     [ "$(v18_variant_container "$(variant_of_primary glm)")" = "$GLM_CONTAINER" ] &&
     [ "$(v18_variant_container "$(variant_of_primary uncensored)")" = "$UNCENSORED_CONTAINER" ] &&
     [ "$(v18_variant_served "$(variant_of_primary glm)")" = "$(served_of_primary glm)" ] &&
     [ "$(v18_variant_served "$(variant_of_primary uncensored)")" = "$(served_of_primary uncensored)" ] )'
check "the deepseek primary's container and id are the 1214 TrellisMX pins'" \
  '( source "$ROOT/scripts/inference/deepseek/ds41-1214-trellismx/pins.sh"
     [ "$TRELLISMX_CONTAINER" = "$DEEPSEEK_CONTAINER" ] && [ "$(served_of_primary deepseek)" = "$TRELLISMX_SERVED" ] )'
check "the deepseek primary runs the 1214 TrellisMX switch" \
  '[ "$DEEPSEEK_SWITCH" = "$ROOT/scripts/inference/deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh" ]'
check "deepseek serves no Hyperflare variant" '[ -z "$(variant_of_primary deepseek)" ]'
# The 1214 launcher's WEIGHTS case names each ds4-native primary's container and id on one line
# each (deepseek, then warmind).
check "the deepseek-1214 and warmind containers and ids are the 1214 launcher's" \
  '( run="$ROOT/scripts/inference/deepseek/ds41-1214-native/run-ds41-1214-native.sh"
     [ "$DS41_1214_RUN" = "$run" ] &&
     [ "$(sed -n "s/^ *NAME=\"\(.*\)\"$/\1/p" "$run" | paste -sd" ")" = "$DS41_1214_CONTAINER $WARMIND_CONTAINER" ] &&
     [ "$(sed -n "s/^ *SERVED_MODEL=\"\(.*\)\"$/\1/p" "$run" | paste -sd" ")" = "$(served_of_primary deepseek-1214) $(served_of_primary warmind)" ] )'
check "the ds4-native primaries serve no Hyperflare variant" '[ -z "$(variant_of_primary deepseek-1214)$(variant_of_primary warmind)" ]'
check "deepseek, deepseek-1214 and warmind are separate containers" \
  '[ "$(printf "%s\n" "$DEEPSEEK_CONTAINER" "$DS41_1214_CONTAINER" "$WARMIND_CONTAINER" | sort -u | wc -l)" = 3 ]'
# The DUO pair: one container, two ids, two ports; the proxy that serves the second must agree.
check "duo and duo-warmind share one container, apart from every other primary's" \
  '[ "$(container_of_primary duo)" = "$DUO_CONTAINER" ] && [ "$(container_of_primary duo-warmind)" = "$DUO_CONTAINER" ] &&
   for p in glm uncensored deepseek deepseek-1214 warmind; do [ "$(container_of_primary "$p")" != "$DUO_CONTAINER" ] || exit 1; done'
check "every primary has a container, and only the DUO pair shares one" \
  '[ "$(for p in "${PRIMARIES[@]}"; do c="$(container_of_primary "$p")"; echo "${c:-MISSING:$p}"; done | sort | uniq -d)" = "$DUO_CONTAINER" ]'
check "the DUO container reads as duo" '[ "$(primary_of_container "$DUO_CONTAINER")" = duo ]'
check "the DUO primaries run the DUO switch (absent until the 2.60 bpw DUO is pinned)" \
  '[ "$DUO_SWITCH" = "$ROOT/scripts/inference/deepseek/ds41-1214-duo/switch-ds41-1214-duo.sh" ]'
check "warmind-duo-proxy serves duo-warmind on :8002 in front of duo on :8000" \
  '( nix="$ROOT/machines/desktop/warmind-duo-proxy.nix"
     grep -Fq "\"--listen 0.0.0.0:$(port_of_primary duo-warmind)\"" "$nix" &&
     grep -Fq "\"--upstream 127.0.0.1:$(port_of_primary duo)\"" "$nix" &&
     grep -Fq "\"--served-id $(served_of_primary duo)\"" "$nix" &&
     grep -Fq "\"--alias $(served_of_primary duo-warmind)\"" "$nix" )'
check "the desktop firewall opens the proxy port" \
  'grep -Eq "allowedTCPPorts = \[[^]]*\b$(port_of_primary duo-warmind)\b" "$ROOT/machines/desktop/default.nix"'
check "every primary is a catalog profile" \
  '( source "$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
     for c in "${PRIMARY_CONTAINERS[@]}"; do
       printf "%s\n" "${INFERENCE_PROFILE_CONTAINERS[@]}" | grep -Fxq "$c" || exit 1
     done )'
check "the retired 1017 containers are catalog profiles, never primaries" \
  '( source "$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
     for c in "${RETIRED_1017_CONTAINERS[@]}"; do
       printf "%s\n" "${INFERENCE_PROFILE_CONTAINERS[@]}" | grep -Fxq "$c" || exit 1
       printf "%s\n" "${PRIMARY_CONTAINERS[@]}" | grep -Fxq "$c" && exit 1
     done; exit 0 )'
check "the retired cyber variants are neither primaries nor catalog profiles" \
  '( source "$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
     for c in glm53-flash-hyperflare-tp2-cyber-hybrid glm53-flash-hyperflare-tp2-cyber-hybrid-bf16; do
       printf "%s\n" "${PRIMARY_CONTAINERS[@]}" "${INFERENCE_PROFILE_CONTAINERS[@]}" | grep -Fxq "$c" && exit 1
     done; exit 0 )'
check "the retired GLM-5.3 full container is neither a primary nor a catalog profile" \
  '( source "$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
     printf "%s\n" "${PRIMARY_CONTAINERS[@]}" "${INFERENCE_PROFILE_CONTAINERS[@]}" | grep -Fxq glm53-native && exit 1; exit 0 )'

# --- dispatch: the real start/stop reach the right launcher with the right variant ---
# Stub launchers print what they were given; the stubs further down replace these functions.
dispatch_dir="$(mktemp -d)"
for stub in glm-switch ds41-1214-run; do
  printf '#!/usr/bin/env bash\necho "%s VARIANT=${VARIANT-unset} PREFILL=${PREFILL-unset} PCIE=${PCIE_PERF_CHECK-unset} WEIGHTS=${WEIGHTS-unset} $*"\n' "$stub" >"$dispatch_dir/$stub"
  chmod +x "$dispatch_dir/$stub"
done
# The deepseek (TrellisMX) switcher's stub prints every knob its launcher reads, and the profile.
# shellcheck disable=SC2016 # expanded by the stub, not here
printf '#!/usr/bin/env bash\necho "deepseek-switch PCIE=${PCIE_PERF_CHECK-unset} KNOBS=${MAX_CONCURRENCY-}${EMBEDDING_TABLES-}${ROW_CACHE-}${PREFIX_CACHE-}${SCHEDULER-}${TRELLISMX_ROOT-}${TRELLISMX_PROFILE-} $*"\n' \
  >"$dispatch_dir/deepseek-switch"
chmod +x "$dispatch_dir/deepseek-switch"
GLM_SWITCH="$dispatch_dir/glm-switch"
DEEPSEEK_SWITCH="$dispatch_dir/deepseek-switch"
DS41_1214_RUN="$dispatch_dir/ds41-1214-run"
check "start deepseek-1214 launches the 1214 launcher with DeepSeek's weights" \
  '[ "$(start_primary deepseek-1214)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=deepseek --launch" ]'
check "stop deepseek-1214 stops DeepSeek's container" \
  '[ "$(stop_primary deepseek-1214)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=deepseek --stop" ]'
check "start warmind launches the 1214 launcher with WARMIND's weights" \
  '[ "$(start_primary warmind)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=warmind --launch" ]'
check "stop warmind stops WARMIND's container" \
  '[ "$(stop_primary warmind)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=warmind --stop" ]'
check "preflight deepseek-1214 and warmind check their own weights' launch" \
  '[ "$(preflight_primary deepseek-1214)$(preflight_primary warmind)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=deepseek --preflightds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=warmind --preflight" ]'
check "the other primaries have no preflight of their own here (their switchers gate themselves)" \
  '[ -z "$(preflight_primary glm)$(preflight_primary deepseek)" ]'
check "an inherited WEIGHTS cannot pick the other ds4-native primary" \
  '[ "$(WEIGHTS=warmind start_primary deepseek-1214)$(WEIGHTS=deepseek stop_primary warmind)" = "ds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=deepseek --launchds41-1214-run VARIANT=unset PREFILL=unset PCIE=unset WEIGHTS=warmind --stop" ]'
check "start deepseek runs its switcher with the PCIe bypass and the launcher's defaults" \
  '[ "$(start_primary deepseek)" = "deepseek-switch PCIE=bypass KNOBS= start" ]'
check "stop deepseek stops it through the same switcher" '[ "$(stop_primary deepseek)" = "deepseek-switch PCIE=bypass KNOBS= stop" ]'
check "no inherited TrellisMX knob, the profile included, reaches its launcher" \
  '[ "$(MAX_CONCURRENCY=16 EMBEDDING_TABLES=ram ROW_CACHE=4G PREFIX_CACHE=0G SCHEDULER=throughput TRELLISMX_ROOT=/tmp TRELLISMX_PROFILE=1017 PCIE_PERF_CHECK=enforce start_primary deepseek)" = "deepseek-switch PCIE=bypass KNOBS= start" ]'
check "the Flare and ds4-native DeepSeek primaries never stand in for each other" \
  '[[ "$(start_primary deepseek)$(stop_primary deepseek)" != *ds41-1214-run* ]] && [[ "$(start_primary deepseek-1214)$(stop_primary deepseek-1214)$(start_primary warmind)$(stop_primary warmind)" != *deepseek-switch* ]]'
check "the Hyperflare launcher never sees the TrellisMX switcher" '[[ "$(start_primary glm)$(start_primary uncensored)" != *deepseek-switch* ]]'
check "start glm serves variant v16" '[ "$(start_primary glm)" = "glm-switch VARIANT=v16 PREFILL=pipelined PCIE=bypass WEIGHTS=unset start" ]'
check "start uncensored serves variant uncensored" '[ "$(start_primary uncensored)" = "glm-switch VARIANT=uncensored PREFILL=pipelined PCIE=bypass WEIGHTS=unset start" ]'
check "stop glm stops v16" '[ "$(stop_primary glm)" = "glm-switch VARIANT=v16 PREFILL=pipelined PCIE=bypass WEIGHTS=unset stop" ]'
check "stop uncensored stops its variant" '[ "$(stop_primary uncensored)" = "glm-switch VARIANT=uncensored PREFILL=pipelined PCIE=bypass WEIGHTS=unset stop" ]'
check "an inherited VARIANT cannot pick the profile" \
  '[ "$(VARIANT=uncensored start_primary glm)" = "glm-switch VARIANT=v16 PREFILL=pipelined PCIE=bypass WEIGHTS=unset start" ]'
check "an inherited PREFILL or PCIE_PERF_CHECK cannot pick the core" \
  '[ "$(PREFILL=rowshard PCIE_PERF_CHECK=enforce start_primary uncensored)" = "glm-switch VARIANT=uncensored PREFILL=pipelined PCIE=bypass WEIGHTS=unset start" ]'
check "stop none does nothing" '[ -z "$(stop_primary none)" ]'
# DUO: one switcher for both, at the same cleared knobs and PCIe bypass as deepseek.
printf '#!/usr/bin/env bash\necho "duo-switch PCIE=${PCIE_PERF_CHECK-unset} KNOBS=${MAX_CONCURRENCY-}${EMBEDDING_TABLES-}${ROW_CACHE-}${PREFIX_CACHE-}${SCHEDULER-}${TRELLISMX_ROOT-}${TRELLISMX_PROFILE-} $*"\n' \
  >"$dispatch_dir/duo-switch"
DUO_SWITCH="$dispatch_dir/duo-switch"
check "a DUO profile without its switcher fails preflight, naming why" \
  '! preflight_primary duo 2>/dev/null && [[ "$(preflight_primary duo-warmind 2>&1)" == *"not pinned yet"* ]]'
chmod +x "$dispatch_dir/duo-switch"
check "a DUO profile with its switcher passes preflight here (its transaction preflights itself)" \
  'preflight_primary duo && preflight_primary duo-warmind'
for p in duo duo-warmind; do
  check "start $p runs the DUO switcher at the launcher's defaults with the PCIe bypass" \
    '[ "$(start_primary "$p")" = "duo-switch PCIE=bypass KNOBS= start" ]'
  check "stop $p stops the one DUO container" '[ "$(stop_primary "$p")" = "duo-switch PCIE=bypass KNOBS= stop" ]'
  check "no inherited TrellisMX knob reaches the DUO launcher ($p)" \
    '[ "$(MAX_CONCURRENCY=16 SCHEDULER=throughput TRELLISMX_PROFILE=1214 PCIE_PERF_CHECK=enforce start_primary "$p")" = "duo-switch PCIE=bypass KNOBS= start" ]'
done
check "deepseek and DUO never stand in for each other" \
  '[[ "$(start_primary deepseek)$(stop_primary deepseek)" != *duo-switch* ]] && [[ "$(start_primary duo)$(stop_primary duo-warmind)" != *deepseek-switch* ]]'
# The dispatcher has no hidden route to a retired launcher: it launches and stops nothing.
for p in "${RETIRED[@]}"; do
  check "a retired primary ($p) launches and stops nothing" '[ -z "$(start_primary "$p")" ] && [ -z "$(stop_primary "$p")" ]'
done
rm -rf "$dispatch_dir"

# --- wait_for_free_gpus: only a numeric reading proves the GPUs free ---------
GPU_FREE_TIMEOUT_SECONDS=1
GPU_POLL_SECONDS=0.1
gpu_reading=""
nvidia-smi() { [ -n "$gpu_reading" ] && printf '%s\n' "$gpu_reading"; return "${NVIDIA_RC:-0}"; }
gpu_wait() { ( wait_for_free_gpus 2>/dev/null ) && echo free || echo busy; }
gpu_reading=$'512\n300';            check "numeric idle reading frees" '[ "$(gpu_wait)" = free ]'
gpu_reading=$'512\n4096';           check "highest card decides" '[ "$(gpu_wait)" = busy ]'
gpu_reading="";                      check "empty reading is not free" '[ "$(gpu_wait)" = busy ]'
gpu_reading="[N/A]";                 check "non-numeric reading is not free" '[ "$(gpu_wait)" = busy ]'
gpu_reading=""; NVIDIA_RC=9;         check "failing nvidia-smi is not free" '[ "$(gpu_wait)" = busy ]'
unset NVIDIA_RC
unset -f nvidia-smi

# --- read_active / read_last against stubbed container state ----------------
DS41_1017_CONTAINER=ds41-1017-native
TRELLISMX_1017_CONTAINER=ds41-flash-trellismx-tp2
INFERENCE_PROFILE_CONTAINERS=(qwen38-27b-bf16 "$GLM_CONTAINER" "$UNCENSORED_CONTAINER" "$DS41_1017_CONTAINER"
  "$TRELLISMX_1017_CONTAINER" "$DS41_1214_CONTAINER" "$WARMIND_CONTAINER" "$DEEPSEEK_CONTAINER" "$DUO_CONTAINER")
declare -A running=() label=() finished=()
inference_container_running() { [ "${running[$1]:-1}" = 0 ]; }
container_label() { printf '%s' "${label[$1]:-}"; }
finished_at() { printf '%s' "${finished[$1]:-0001-01-01T00:00:00Z}"; }
state() { running=(); label=(); finished=(); }

state; running[$GLM_CONTAINER]=0
check "active glm" '[ "$(read_active)" = glm ]'
state; running[$UNCENSORED_CONTAINER]=0
check "active uncensored" '[ "$(read_active)" = uncensored ]'
state; running[$DEEPSEEK_CONTAINER]=0
check "active deepseek (the 1214 TrellisMX container), whatever its label says" '[ "$(read_active)" = deepseek ]'
state; running[$DS41_1214_CONTAINER]=0; label[$DS41_1214_CONTAINER]=warmind-1017-native
check "the 1214 native container is deepseek-1214 even labelled as WARMIND" '[ "$(read_active)" = deepseek-1214 ]'
state; running[$WARMIND_CONTAINER]=0
check "active warmind (the 1214 WARMIND container)" '[ "$(read_active)" = warmind ]'
state; running[$DS41_1214_CONTAINER]=0; running[$WARMIND_CONTAINER]=0
check "both ds4-native 1214 primaries up" '[ "$(read_active)" = multiple ]'
state; running[$GLM_CONTAINER]=0; running[$UNCENSORED_CONTAINER]=0
check "both Hyperflare variants up" '[ "$(read_active)" = multiple ]'
state; running[$DEEPSEEK_CONTAINER]=0; running[$DS41_1214_CONTAINER]=0
check "both DeepSeek primaries up" '[ "$(read_active)" = multiple ]'
state; running[$DEEPSEEK_CONTAINER]=0; running[$GLM_CONTAINER]=0
check "deepseek and Hyperflare up" '[ "$(read_active)" = multiple ]'
state; running[qwen38-27b-bf16]=0
check "foreign profile on the GPUs" '[ "$(read_active)" = "other:qwen38-27b-bf16" ]'
state; running[$DS41_1017_CONTAINER]=0; label[$DS41_1017_CONTAINER]=deepseek-v4.1-flash-native
check "a retired 1017 native container on the GPUs is foreign" '[ "$(read_active)" = "other:$DS41_1017_CONTAINER" ]'
state; running[$TRELLISMX_1017_CONTAINER]=0
check "the retired 1017 TrellisMX container on the GPUs is foreign" '[ "$(read_active)" = "other:$TRELLISMX_1017_CONTAINER" ]'
state; running[$DUO_CONTAINER]=0
check "active duo (the DUO container, which serves duo-warmind too)" '[ "$(read_active)" = duo ]'
state; running[$DUO_CONTAINER]=0; running[$DEEPSEEK_CONTAINER]=0
check "DUO and deepseek up" '[ "$(read_active)" = multiple ]'
state; finished[$DUO_CONTAINER]=2026-12-20T10:00:00Z; finished[$DEEPSEEK_CONTAINER]=2026-12-20T09:00:00Z
check "the DUO container stopped last reads as duo" '[ "$(read_last)" = duo ]'
state
check "nothing running" '[ "$(read_active)" = none ]'
state; finished[$DS41_1214_CONTAINER]=2026-12-16T12:00:00Z; finished[$DEEPSEEK_CONTAINER]=2026-12-16T11:00:00Z
check "deepseek-1214 stopped last" '[ "$(read_last)" = deepseek-1214 ]'
state; finished[$DS41_1214_CONTAINER]=2026-12-16T10:00:00Z; finished[$DEEPSEEK_CONTAINER]=2026-12-16T11:00:00Z
check "deepseek stopped after deepseek-1214" '[ "$(read_last)" = deepseek ]'
state; finished[$DS41_1214_CONTAINER]=2026-12-17T10:00:00Z; finished[$WARMIND_CONTAINER]=2026-12-17T11:00:00Z
check "warmind stopped after deepseek-1214" '[ "$(read_last)" = warmind ]'
state; finished[$DS41_1017_CONTAINER]=2026-12-16T13:00:00Z; finished[$TRELLISMX_1017_CONTAINER]=2026-12-16T13:00:00Z; finished[$GLM_CONTAINER]=2026-12-16T09:00:00Z
check "a retired 1017 container that stopped later is never the last primary" '[ "$(read_last)" = glm ]'
state; finished[$GLM_CONTAINER]=2026-11-14T10:00:00Z; finished[$UNCENSORED_CONTAINER]=2026-11-14T11:00:00Z
check "uncensored stopped last" '[ "$(read_last)" = uncensored ]'
state; finished[$GLM_CONTAINER]=2026-11-14T12:00:00Z; finished[$UNCENSORED_CONTAINER]=2026-11-14T11:00:00Z
check "glm stopped after uncensored" '[ "$(read_last)" = glm ]'
state
check "neither ever ran" '[ "$(read_last)" = none ]'

# --- switch_to sequencing with stubbed effects -------------------------------
# Each stub appends to a call log; FAIL_STARTS lists primaries whose start fails.
log_file="$(mktemp)"
trap 'rm -f "$log_file"' EXIT
stop_primary() { echo "stop:$1" >>"$log_file"; return "${STOP_RC:-0}"; }
start_primary() { echo "start:$1" >>"$log_file"; [[ " ${FAIL_STARTS:-} " != *" $1 "* ]]; }
inference_require_idle_endpoint() { echo idle >>"$log_file"; return "${IDLE_RC:-0}"; }
wait_for_free_gpus() { echo gpus >>"$log_file"; return 0; }
report() { echo "report:$1" >>"$log_file"; }
preflight_primary() { echo "preflight:$1" >>"$log_file"; return "${PREFLIGHT_RC:-0}"; }
# switch_out, switch_rc and calls are read by the check() eval strings below.
# shellcheck disable=SC2034
run_switch() {
  : >"$log_file"
  switch_rc=0
  switch_out="$( (switch_to "$1" "$2") 2>&1)" || switch_rc=$?
  calls="$(paste -sd' ' "$log_file")"
}

run_switch deepseek glm
check "to deepseek: its own switcher does gate and rollback" '[ "$switch_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
FAIL_STARTS="deepseek" run_switch deepseek glm
check "failed deepseek switch fails without a report" '[ "$switch_rc" = 1 ] && [ "$calls" = "start:deepseek" ]'
run_switch deepseek deepseek-1214
check "1214 native to deepseek goes straight to its switcher" '[ "$switch_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
run_switch deepseek-1214 deepseek
check "deepseek to 1214 native: gate, stop deepseek, wait, start, report" \
  '[ "$switch_rc" = 0 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:deepseek gpus start:deepseek-1214 report:deepseek-1214" ]'
FAIL_STARTS="deepseek-1214" run_switch deepseek-1214 glm
check "a failed 1214 start restores glm" \
  '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:glm gpus start:deepseek-1214 gpus start:glm" ]'
FAIL_STARTS="deepseek-1214 glm" run_switch deepseek-1214 glm
check "failed rollback says nothing serves" '[ "$switch_rc" = 1 ] && [[ "$switch_out" == *"nothing serves"* ]]'
FAIL_STARTS="deepseek-1214" run_switch deepseek-1214 deepseek
check "a failed 1214 start restores deepseek" \
  '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:deepseek gpus start:deepseek-1214 gpus start:deepseek" ]'
IDLE_RC=1 run_switch deepseek-1214 glm
check "busy endpoint stops nothing" '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:deepseek-1214 idle" ]'
STOP_RC=1 run_switch deepseek-1214 glm
check "a failed stop starts nothing" '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:glm" ]'
PREFLIGHT_RC=1 run_switch warmind deepseek-1214
check "a target that fails its preflight stops nothing: the current primary keeps serving" \
  '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:warmind" ] && [[ "$switch_out" == *"warmind fails its preflight; deepseek-1214 keeps serving"* ]]'
run_switch deepseek-1214 none
check "1214 from nothing: no idle gate, no rollback target" \
  '[ "$switch_rc" = 0 ] && [ "$calls" = "preflight:deepseek-1214 stop:none gpus start:deepseek-1214 report:deepseek-1214" ]'
run_switch glm deepseek
check "to glm: its own switcher does gate and rollback" '[ "$switch_rc" = 0 ] && [ "$calls" = "start:glm report:glm" ]'
FAIL_STARTS="glm" run_switch glm deepseek
check "failed glm switch fails without a report" '[ "$switch_rc" = 1 ] && [ "$calls" = "start:glm" ]'
run_switch uncensored deepseek-1214
check "to uncensored: its switcher does gate and rollback" '[ "$switch_rc" = 0 ] && [ "$calls" = "start:uncensored report:uncensored" ]'
run_switch uncensored glm
check "glm to uncensored stays inside the Hyperflare switcher" '[ "$switch_rc" = 0 ] && [ "$calls" = "start:uncensored report:uncensored" ]'
run_switch duo glm
check "to duo: preflight, then its own switcher does gate and rollback" \
  '[ "$switch_rc" = 0 ] && [ "$calls" = "preflight:duo start:duo report:duo" ]'
run_switch duo-warmind deepseek
check "to duo-warmind from another container: the same DUO transaction, reported as duo-warmind" \
  '[ "$switch_rc" = 0 ] && [ "$calls" = "preflight:duo-warmind start:duo-warmind report:duo-warmind" ]'
PREFLIGHT_RC=1 run_switch duo deepseek
check "an unpinned DUO stops nothing: deepseek keeps serving" \
  '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:duo" ] && [[ "$switch_out" == *"duo fails its preflight; deepseek keeps serving"* ]]'
FAIL_STARTS="duo" run_switch duo glm
check "a failed DUO switch fails without a report" '[ "$switch_rc" = 1 ] && [ "$calls" = "preflight:duo start:duo" ]'
REPORT_RC=1
report() { echo "report:$1" >>"$log_file"; return "${REPORT_RC:-0}"; }
run_switch glm deepseek
check "a failed glm report fails the switch" '[ "$switch_rc" = 1 ] && [ "$calls" = "start:glm report:glm" ]'
unset REPORT_RC

# --- run_request: state in, decision, effects (stubbed above) ----------------
# request_out and request_rc are read by the check() eval strings below.
# shellcheck disable=SC2034
run() {
  : >"$log_file"
  request_rc=0
  request_out="$( (run_request "$1") 2>&1)" || request_rc=$?
  calls="$(paste -sd' ' "$log_file")"
}
# GLM serves; deepseek was the last primary to stop.
state; running[$GLM_CONTAINER]=0; finished[$DEEPSEEK_CONTAINER]=2026-12-16T10:00:00Z
run status
check "status names the served id and toggles GLM to uncensored whatever ran last" \
  '[ "$request_rc" = 0 ] && [ "$request_out" = "active:     glm (glm-5.3-flash-hyperflare-tp2-v18)"$'"'"'\n'"'"'"last:       deepseek"$'"'"'\n'"'"'"toggle ->   start:uncensored" ] && [ -z "$calls" ]'
run toggle
check "toggle from GLM switches to uncensored through the Hyperflare switcher" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "start:uncensored report:uncensored" ]'
run glm
check "already-serving request reports without switching" '[ "$request_rc" = 0 ] && [ "$calls" = "report:glm" ]'
run deepseek
check "glm to deepseek goes straight to the TrellisMX switcher" '[ "$request_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
state; running[$UNCENSORED_CONTAINER]=0
run status
check "status names uncensored's served id and toggles uncensored to GLM" \
  '[ "$request_rc" = 0 ] && [[ "$request_out" == *"active:     uncensored (glm-5.3-flash-hyperflare-tp2-v18-uncensored)"* ]] && [[ "$request_out" == *"toggle ->   start:glm"* ]]'
run toggle
check "toggle from uncensored switches to GLM through the Hyperflare switcher" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "start:glm report:glm" ]'
state; finished[$UNCENSORED_CONTAINER]=2026-11-14T11:00:00Z
run toggle
check "toggle with nothing running resumes uncensored" '[ "$request_rc" = 0 ] && [ "$calls" = "start:uncensored report:uncensored" ]'
state; running[$DEEPSEEK_CONTAINER]=0
run status
check "status names deepseek's served id and says toggle is refused" \
  '[ "$request_rc" = 0 ] && [[ "$request_out" == *"active:     deepseek (deepseek-v4.1-flash-1214-trellismx-tp2)"* ]] && [[ "$request_out" == *"toggle ->   error:deepseek has no uncensored counterpart"* ]] && [ -z "$calls" ]'
run toggle
check "toggle from deepseek is refused and touches nothing" \
  '[ "$request_rc" = 1 ] && [ -z "$calls" ] && [[ "$request_out" == *"name one: $PRIMARY_NAMES"* ]]'
run deepseek
check "an already-serving deepseek reports without switching" '[ "$request_rc" = 0 ] && [ "$calls" = "report:deepseek" ]'
run deepseek-1214
check "deepseek to 1214 native goes through the ds4-native path" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:deepseek gpus start:deepseek-1214 report:deepseek-1214" ]'
run glm
check "deepseek to glm goes through the Hyperflare switcher" '[ "$request_rc" = 0 ] && [ "$calls" = "start:glm report:glm" ]'
state; finished[$DEEPSEEK_CONTAINER]=2026-12-16T12:00:00Z
run toggle
check "toggle with nothing running resumes deepseek" '[ "$request_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
state; running[$DS41_1214_CONTAINER]=0
run status
check "status names deepseek-1214's served id and toggles it to warmind" \
  '[ "$request_rc" = 0 ] && [[ "$request_out" == *"active:     deepseek-1214 (deepseek-v4.1-flash-1214-native)"* ]] && [[ "$request_out" == *"toggle ->   start:warmind"* ]] && [ -z "$calls" ]'
run deepseek-1214
check "an already-serving deepseek-1214 reports without switching" '[ "$request_rc" = 0 ] && [ "$calls" = "report:deepseek-1214" ]'
run toggle
check "toggle from deepseek-1214 to warmind: gate, stop, wait, start, report" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "preflight:warmind idle stop:deepseek-1214 gpus start:warmind report:warmind" ]'
state; running[$WARMIND_CONTAINER]=0
run status
check "status names warmind's served id and toggles it to deepseek-1214" \
  '[ "$request_rc" = 0 ] && [[ "$request_out" == *"active:     warmind (warmind-1214-native)"* ]] && [[ "$request_out" == *"toggle ->   start:deepseek-1214"* ]]'
run toggle
check "toggle from warmind back to deepseek-1214 through the ds4-native path" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:warmind gpus start:deepseek-1214 report:deepseek-1214" ]'
FAIL_STARTS="deepseek-1214" run toggle
check "a failed deepseek-1214 start restores warmind" \
  '[ "$request_rc" = 1 ] && [ "$calls" = "preflight:deepseek-1214 idle stop:warmind gpus start:deepseek-1214 gpus start:warmind" ]'
run deepseek
check "warmind to deepseek goes straight to the TrellisMX switcher" '[ "$request_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
state; running[$DUO_CONTAINER]=0
run status
check "status names duo's served id and says toggle is refused on DUO" \
  '[ "$request_rc" = 0 ] && [[ "$request_out" == *"active:     duo (deepseek-v4.1-flash-1214-duo-tp2)"* ]] && [[ "$request_out" == *"toggle ->   error:the DUO container serves stock and WARMIND at once"* ]] && [ -z "$calls" ]'
run duo-warmind
check "duo-warmind while DUO serves: reported, nothing stopped or started" '[ "$request_rc" = 0 ] && [ "$calls" = "report:duo-warmind" ]'
run duo
check "duo while DUO serves: reported, nothing stopped or started" '[ "$request_rc" = 0 ] && [ "$calls" = "report:duo" ]'
run toggle
check "toggle on DUO is refused and touches nothing" \
  '[ "$request_rc" = 1 ] && [ -z "$calls" ] && [[ "$request_out" == *"name duo or duo-warmind"* ]]'
run deepseek
check "DUO to deepseek goes straight to the TrellisMX switcher" '[ "$request_rc" = 0 ] && [ "$calls" = "start:deepseek report:deepseek" ]'
run warmind
check "DUO to the native warmind: preflight, gate, stop DUO, wait, start" \
  '[ "$request_rc" = 0 ] && [ "$calls" = "preflight:warmind idle stop:duo gpus start:warmind report:warmind" ]'
FAIL_STARTS="warmind" run warmind
check "a failed native start restores DUO" \
  '[ "$request_rc" = 1 ] && [ "$calls" = "preflight:warmind idle stop:duo gpus start:warmind gpus start:duo" ]'
state; running[$GLM_CONTAINER]=0
for retired in glm-native trellis; do
  run "$retired"
  check "a retired primary ($retired) cannot be requested: refused, nothing touched" \
    '[ "$request_rc" = 1 ] && [ -z "$calls" ] && [[ "$request_out" == *"unknown request"* ]]'
done
state; running[$DS41_1017_CONTAINER]=0; label[$DS41_1017_CONTAINER]=warmind-1017-native
run deepseek
check "a retired 1017 container holding the GPUs refuses every switch" \
  '[ "$request_rc" = 1 ] && [ -z "$calls" ] && [[ "$request_out" == *"$DS41_1017_CONTAINER holds the GPUs"* ]]'
state; running[qwen38-27b-bf16]=0
run toggle
check "a foreign profile refuses the switch and touches nothing" \
  '[ "$request_rc" = 1 ] && [ -z "$calls" ] && [[ "$request_out" == *"qwen38-27b-bf16 holds the GPUs"* ]]'
inference_container_running() { return 2; }
run status
check "an uninspectable container fails the request" '[ "$request_rc" = 1 ] && [ -z "$calls" ]'

if [ "$failures" -ne 0 ]; then
  echo "switch-primary unit: $failures of $cases checks FAILED" >&2
  exit 1
fi
echo "switch-primary unit: PASS ($cases checks)"
