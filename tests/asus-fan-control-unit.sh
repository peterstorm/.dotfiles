#!/usr/bin/env bash
# Unit tests for asus-fan-control's control law (machines/desktop/fan-control/fan-law.sh). Pure:
# sources the law alone, so no sysfs, GPU or root. Properties over the input space, then replays
# of the burst pattern that made the fans hunt (2026-12-17) through the old lookup and through
# fan_tick, the same per-loop function the daemon runs. Also run by `nix flake check`
# (tests/asus-fan-control-check.nix).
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

# --- fan_guard: the cap up to FAN_GUARD_FROM, a ramp to 255 at FAN_THROTTLE_PECI ----------------
check "guard: cap at the guard's start" '[ "$(fan_guard "$FAN_GUARD_FROM" 190)" = 190 ]'
check "guard: halfway up the ramp" '[ "$(fan_guard 81000 155)" = 205 ]'
check "guard: 255 at the throttle point" '[ "$(fan_guard "$FAN_THROTTLE_PECI" 130)" = 255 ]'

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
check "targets: load duties at 60 °C" '[ "$(fan_targets 60000 0)" = "130 175 152" ]'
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
      check "step $p->$g: down by exactly $want" '[ "$n" -eq $((p - want)) ]'
    fi
  done
done
# Fixed examples, independent of the formula above.
check "step: first loop takes the target" '[ "$(fan_step "" 171)" = 171 ]'
check "step: 255 -> 130 drops 7 (125/16)" '[ "$(fan_step 255 130)" = 248 ]'
check "step: 131 -> 130 lands on the target" '[ "$(fan_step 131 130)" = 130 ]'
check "step: 20 -> 18 drops the minimum 1" '[ "$(fan_step 20 18)" = 19 ]'
check "step: 100 -> 171 rises 6" '[ "$(fan_step 100 171)" = 106 ]'
check "step: 128 -> 130 lands on the target" '[ "$(fan_step 128 130)" = 130 ]'

# --- fan_busy: a busy sample sets the hold, an idle one counts it down to 0 ---------------------
for hold in $(seq 0 20); do
  for util in 0 5 14 15 16 50 100; do
    b=$(fan_busy "$hold" "$util")
    if [ "$util" -ge "$FAN_BUSY_UTIL" ]; then
      check "busy $hold/$util: a busy sample sets the hold" '[ "$b" -eq "$FAN_BUSY_HOLD" ]'
    else
      check "busy $hold/$util: an idle sample counts down, never below 0" '[ "$b" -eq $((hold > 0 ? hold - 1 : 0)) ]'
    fi
  done
done
hold=0
hold=$(fan_busy "$hold" 40)
for _ in $(seq 1 11); do hold=$(fan_busy "$hold" 3); done
check "busy: still load-curved 11 loops after the last busy sample" '[ "$hold" -eq 1 ]'
hold=$(fan_busy "$hold" 3)
check "busy: quiet after 12 loops (~60 s)" '[ "$hold" -eq 0 ]'

# --- fan_tick: one loop of the law ---------------------------------------------------------------
check "tick: the first loop takes the targets" '[ "$(fan_tick "" "" "" "" 60000 0)" = "60000 130 175 152" ]'
check "tick: smooths, then steps each fan" '[ "$(fan_tick 60000 130 175 152 72000 0)" = "62000 130 181 158" ]'
check "tick: quiet curves step down" '[ "$(fan_tick 45000 130 175 152 45000 1)" = "45000 128 170 148" ]'

# --- the daemon runs the law through fan_tick and writes each duty to its own fan ---------------
daemon="$ROOT/machines/desktop/default.nix"
for want in \
  'read -r ema p2 p3 p6 <<<"$(fan_tick "$ema" "$p2" "$p3" "$p6" "$peci" "$quiet")"' \
  "busy_hold=\$(fan_busy \"\$busy_hold\" \"''\${umax:-100}\")" \
  'ed pwm2 "$p2"' 'ed pwm3 "$p3"' 'ed pwm6 "$p6"' \
  "text = builtins.readFile ./fan-control/fan-law.sh + ''"; do
  check "daemon: $want" 'grep -qF -- "$want" "$daemon"'
done

# --- replays ------------------------------------------------------------------------------------
# run_law SAMPLE...: the duties "COOLER CASE3 CASE6" after each 5 s loop of fan_tick, one a line.
# A SAMPLE is a PECI reading (load curves) or PECI:q (quiet curves).
run_law() {
  local ema="" p2="" p3="" p6="" s peci quiet
  for s in "$@"; do
    peci=${s%:q}
    quiet=0; [ "$peci" = "$s" ] || quiet=1
    read -r ema p2 p3 p6 <<<"$(fan_tick "$ema" "$p2" "$p3" "$p6" "$peci" "$quiet")"
    echo "$p2 $p3 $p6"
  done
}
# replay SAMPLE...: run the law into law (cooler), case3 and case6, one entry per sample. A
# failing law aborts the script (set -e sees the substitution), and a short output fails a check,
# so no replay below can pass on missing data.
replay() {
  local out row c2 c3 c6
  samples=$#
  out=$(run_law "$@")
  law=(); case3=(); case6=()
  while read -r c2 c3 c6; do law+=("$c2"); case3+=("$c3"); case6+=("$c6"); done <<<"$out"
  check "replay: one duty per sample (${#law[@]} of $samples)" '[ "${#law[@]}" -eq "$samples" ]'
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
peak() { printf '%s\n' "$@" | sort -n | tail -1; }

# The burst pattern measured 2026-12-17 22:24-22:25 under trellis (PECI every 5 s), as a 50 s
# cycle repeated for 10 minutes.
cycle=(80000 82000 83000 82000 80000 75000 67000 70000 76000 79000)
burst=()
for _ in $(seq 1 12); do burst+=("${cycle[@]}"); done

replay "${burst[@]}"
settled=$(printf '%s\n' "${law[@]:60}" | spread)   # the last 5 minutes: settled
settled3=$(printf '%s\n' "${case3[@]:60}" | spread)
settled6=$(printf '%s\n' "${case6[@]:60}" | spread)
hunted=$(run_lookup "${burst[@]}" | spread)
check "replay bursts: the old lookup hunts (spread $hunted >= 60)" '[ "$hunted" -ge 60 ]'
check "replay bursts: the law holds the cooler at one speed (spread $settled <= 10)" '[ "$settled" -le 10 ]'
check "replay bursts: and both case fans (spreads $settled3, $settled6 <= 10)" '[ "$settled3" -le 10 ] && [ "$settled6" -le 10 ]'

# Sustained heat: PECI steps 60 -> 82 °C and stays. The cooler reaches the 82 °C target
# (guard: 130 + 125 * 4/6 = 213) within 40 loops (200 s), and never exceeds it.
heat=()
for _ in $(seq 1 4); do heat+=(60000); done
for _ in $(seq 1 60); do heat+=(82000); done
replay "${heat[@]}"
reached=""
for i in "${!law[@]}"; do [ "${law[$i]}" -ge 210 ] && { reached=$i; break; }; done
check "replay heat: reaches the 82 °C target within 40 loops (at ${reached:-never})" '[ -n "$reached" ] && [ "$reached" -le 40 ]'
check "replay heat: never past the target" '[ "$(peak "${law[@]}")" -le 213 ]'

# The first live trial (2026-12-17): one 84 °C sample sent every fan to 255 and held them there
# for minutes after the load ended. A lone spike now moves each fan by at most one up-step.
spike=("${burst[@]:0:60}" 84500 "${cycle[@]}")
replay "${spike[@]}"
check "replay spike: a lone 84.5 °C sample moves the cooler by at most $FAN_STEP_UP (${law[59]} -> ${law[60]})" \
  '[ $((law[60] - law[59])) -le "$FAN_STEP_UP" ]'
check "replay spike: and each case fan" \
  '[ $((case3[60] - case3[59])) -le "$FAN_STEP_UP" ] && [ $((case6[60] - case6[59])) -le "$FAN_STEP_UP" ]'
check "replay spike: no latch, the cooler below 200 after it" '[ "$(peak "${law[@]:60}")" -lt 200 ]'

# Load ends: after the bursts the CPU idles at 50 °C. The cooler is back within 5 of its load
# floor (130) inside 2 minutes, not the 10+ a fixed 1-a-loop step-down would take.
idle=("${burst[@]}")
for _ in $(seq 1 24); do idle+=(50000); done
replay "${idle[@]}"
check "replay idle: back to the floor within 2 minutes (${law[-1]})" '[ "${law[-1]}" -le 135 ]'

# Quiet to load: 5 idle minutes on the quiet curves, then the bursts start on the load curves.
# The switch is rate-limited like any target change (no fan jumps more than one up-step), and
# the bursts then settle as they do from cold.
quiet_then_load=()
for _ in $(seq 1 60); do quiet_then_load+=("45000:q"); done
quiet_then_load+=("${burst[@]}")
replay "${quiet_then_load[@]}"
check "replay quiet: idle on the quiet floors (${law[59]} ${case3[59]} ${case6[59]})" \
  '[ "${law[59]} ${case3[59]} ${case6[59]}" = "90 85 85" ]'
for i in $(seq 60 70); do
  check "replay quiet->load loop $i: each fan rises at most $FAN_STEP_UP" \
    '[ $((law[i] - law[i - 1])) -le "$FAN_STEP_UP" ] && [ $((case3[i] - case3[i - 1])) -le "$FAN_STEP_UP" ] && [ $((case6[i] - case6[i - 1])) -le "$FAN_STEP_UP" ]'
done
check "replay quiet->load: settles as from cold (spread $(printf '%s\n' "${law[@]:120}" | spread) <= 10)" \
  '[ "$(printf "%s\n" "${law[@]:120}" | spread)" -le 10 ]'

# Full heat: a smoothed PECI at the throttle point still reaches 255.
hot=()
for _ in $(seq 1 60); do hot+=(86000); done
replay "${hot[@]}"
check "replay hot: sustained throttle-point heat reaches 255 (${law[-1]} ${case3[-1]} ${case6[-1]})" \
  '[ "${law[-1]} ${case3[-1]} ${case6[-1]}" = "255 255 255" ]'

if [ "$failures" -gt 0 ]; then
  echo "asus-fan-control unit: $failures of $cases checks FAILED" >&2
  exit 1
fi
echo "asus-fan-control unit: all $cases checks passed"
