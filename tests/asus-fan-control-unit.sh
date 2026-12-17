#!/usr/bin/env bash
# Unit tests for asus-fan-control's control law (machines/desktop/fan-control/fan-law.sh). Pure:
# sources the law alone, so no sysfs, GPU or root. Properties over the input space, then replays
# of the burst pattern that made the fans hunt (2026-12-17) through the old lookup and the law.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=machines/desktop/fan-control/fan-law.sh
source "$ROOT/machines/desktop/fan-control/fan-law.sh"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

# --- fan_interp --------------------------------------------------------------------------------
check "interp: clamps below" '[ "$(fan_interp 40000 50000 115 70000 190)" = 115 ]'
check "interp: clamps above" '[ "$(fan_interp 90000 50000 115 70000 190)" = 190 ]'
check "interp: midpoint" '[ "$(fan_interp 60000 50000 100 70000 200)" = 150 ]'

# --- fan_targets: monotone in PECI, floors, caps below the guard, 255 at the throttle point ----
for quiet in 0 1; do
  prev=(0 0 0)
  for t in $(seq 30000 250 95000); do
    read -r d2 d3 d6 <<<"$(fan_targets "$t" "$quiet")"
    cur=("$d2" "$d3" "$d6")
    for i in 0 1 2; do
      check "targets q=$quiet t=$t fan$i: monotone" '[ "${cur[$i]}" -ge "${prev[$i]}" ]'
      check "targets q=$quiet t=$t fan$i: within 0-255" '[ "${cur[$i]}" -ge 0 ] && [ "${cur[$i]}" -le 255 ]'
    done
    if [ "$t" -le "$FAN_GUARD_FROM" ]; then
      check "targets q=$quiet t=$t: caps hold below the guard" '[ "$d2" -le 130 ] && [ "$d3" -le 235 ] && [ "$d6" -le 190 ]'
    fi
    if [ "$t" -ge "$FAN_THROTTLE_PECI" ]; then
      check "targets q=$quiet t=$t: full at the throttle point" '[ "$d2 $d3 $d6" = "255 255 255" ]'
    fi
    prev=("${cur[@]}")
  done
done
check "targets: load cooler flat 130" '[ "$(fan_targets 60000 0)" = "130 175 152" ]'
check "targets: quiet floors" '[ "$(fan_targets 45000 1)" = "90 85 85" ]'

# --- fan_smooth: starts at the first sample, converges, never leaves the samples' range --------
check "smooth: first sample" '[ "$(fan_smooth "" 61000)" = 61000 ]'
for target in 45000 70000 83000; do
  ema=60000
  for _ in $(seq 1 100); do ema=$(fan_smooth "$ema" "$target"); done
  check "smooth: converges to $target" '[ $((ema > target ? ema - target : target - ema)) -lt "$FAN_SMOOTH_DIV" ]'
done
ema=""
for s in 67000 83000 70000 80000 75000 82000 66000; do
  ema=$(fan_smooth "$ema" "$s")
  check "smooth: within the samples' range ($ema)" '[ "$ema" -ge 66000 ] && [ "$ema" -le 83000 ]'
done

# --- fan_step: toward the target, never past it, up at most FAN_STEP_UP, down by the larger of
# FAN_STEP_DOWN and 1/FAN_DOWN_DIV of the gap -------------------------------------------------------
for p in $(seq 0 5 255); do
  for g in $(seq 0 5 255); do
    n=$(fan_step "$p" "$g")
    if [ "$g" -ge "$p" ]; then
      check "step $p->$g: up by at most $FAN_STEP_UP, not past" '[ "$n" -ge "$p" ] && [ "$n" -le "$g" ] && [ $((n - p)) -le "$FAN_STEP_UP" ]'
      check "step $p->$g: moves unless there" '[ "$g" -eq "$p" ] || [ "$n" -gt "$p" ]'
    else
      gap=$((p - g)); want=$((gap / FAN_DOWN_DIV)); [ "$want" -ge "$FAN_STEP_DOWN" ] || want=$FAN_STEP_DOWN
      [ "$want" -le "$gap" ] || want=$gap
      check "step $p->$g: down by exactly $want" '[ "$n" -eq $((p - want)) ]'
    fi
  done
done
check "step: first loop takes the target" '[ "$(fan_step "" 171)" = 171 ]'

# --- replays ------------------------------------------------------------------------------------
# run_law TRACE...: the cooler duty after each 5 s loop under the law, in load mode, one a line.
run_law() {
  local ema="" p2="" t2 _t3 _t6 s
  for s in "$@"; do
    ema=$(fan_smooth "$ema" "$s")
    read -r t2 _t3 _t6 <<<"$(fan_targets "$ema" 0)"
    p2=$(fan_step "$p2" "$t2")
    echo "$p2"
  done
}
# run_lookup TRACE...: the pre-2026-12-17 daemon: every 4th sample (20 s loop) straight to a duty.
run_lookup() {
  local i=0 s
  for s in "$@"; do
    if [ $((i % 4)) -eq 0 ]; then read -r d2 _ <<<"$(fan_targets "$s" 0)"; echo "$d2"; fi
    i=$((i + 1))
  done
}
spread() { sort -n | sed -n '1p;$p' | paste -sd' ' | awk '{print $2 - $1}'; }

# The burst pattern measured 2026-12-17 22:24-22:25 under trellis (PECI every 5 s), as a 50 s
# cycle repeated for 10 minutes.
cycle=(80000 82000 83000 82000 80000 75000 67000 70000 76000 79000)
burst=()
for _ in $(seq 1 12); do burst+=("${cycle[@]}"); done

mapfile -t law < <(run_law "${burst[@]}")
settled=$(printf '%s\n' "${law[@]:60}" | spread)   # the last 5 minutes: settled
hunted=$(run_lookup "${burst[@]}" | spread)
check "replay bursts: the old lookup hunts (spread $hunted >= 60)" '[ "$hunted" -ge 60 ]'
check "replay bursts: the law holds one speed (spread $settled <= 10)" '[ "$settled" -le 10 ]'

# Sustained heat: PECI steps 60 -> 82 °C and stays. The cooler reaches the 82 °C target
# (guard: 130 + 125 * 4/6 = 213) within 40 loops (200 s), and never exceeds it.
heat=()
for _ in $(seq 1 4); do heat+=(60000); done
for _ in $(seq 1 60); do heat+=(82000); done
mapfile -t law < <(run_law "${heat[@]}")
reached=""
for i in "${!law[@]}"; do [ "${law[$i]}" -ge 210 ] && { reached=$i; break; }; done
check "replay heat: reaches the 82 °C target within 40 loops (at ${reached:-never})" '[ -n "$reached" ] && [ "$reached" -le 40 ]'
check "replay heat: never past the target" '[ "$(printf "%s\n" "${law[@]}" | sort -n | tail -1)" -le 213 ]'

# The first live trial (2026-12-17): one 84 °C sample sent every fan to 255 and held them there
# for minutes after the load ended. A lone spike now moves the cooler by at most one up-step.
spike=("${burst[@]:0:60}" 84500 "${cycle[@]}")
mapfile -t law < <(run_law "${spike[@]}")
check "replay spike: a lone 84.5 °C sample moves the cooler by at most $FAN_STEP_UP (${law[59]} -> ${law[60]})" \
  '[ $((law[60] - law[59])) -le "$FAN_STEP_UP" ]'
check "replay spike: no latch, below 200 after it" '[ "$(printf "%s\n" "${law[@]:60}" | sort -n | tail -1)" -lt 200 ]'

# Load ends: after the bursts the CPU idles at 50 °C. The cooler is back within 5 of its load
# floor (130) inside 2 minutes, not the 10+ a fixed 1-a-loop step-down would take.
idle=("${burst[@]}")
for _ in $(seq 1 24); do idle+=(50000); done
mapfile -t law < <(run_law "${idle[@]}")
check "replay idle: back to the floor within 2 minutes (${law[-1]})" '[ "${law[-1]}" -le 135 ]'

# Full heat: a smoothed PECI at the throttle point still reaches 255.
hot=()
for _ in $(seq 1 60); do hot+=(86000); done
mapfile -t law < <(run_law "${hot[@]}")
check "replay hot: sustained throttle-point heat reaches 255 (${law[-1]})" '[ "${law[-1]}" = 255 ]'

if [ "$failures" -gt 0 ]; then
  echo "asus-fan-control unit: $failures of $cases checks FAILED" >&2
  exit 1
fi
echo "asus-fan-control unit: all $cases checks passed"
