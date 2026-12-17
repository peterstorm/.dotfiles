# shellcheck shell=bash
# The fan control law for asus-fan-control (machines/desktop/default.nix): pure functions of their
# arguments, no sysfs or GPU reads, so tests/asus-fan-control-unit.sh exercises them directly.
# Temperatures are PECI millidegrees, duties PWM 0-255. Duties are for the cooler (pwm2, CPU_OPT:
# the Arctic AIO's pump + rad fans) and the two tach'd case fans (pwm3 CHA_FAN1, pwm6).
#
# Why a law and not a lookup (2026-12-17): under bursty inference the GPUs swing 400 W <-> ~110 W
# every 10-30 s and PECI follows, 67 <-> 83 °C within seconds, right across the 78-84 °C guard
# band. Mapping each instantaneous sample straight to a duty put every spike on the fans: the
# cooler hunted 130 -> 171 -> 213 -> 130 (~1750 <-> 2600 RPM) every loop. The law smooths PECI
# (fan_smooth), maps the smoothed value through the curves (fan_targets), and moves each duty
# toward its target at a bounded rate (fan_step), so a burst pattern settles on one held speed.
#
# No raw-spike override: the first live trial (2026-12-17) sent every fan to 255 on a single
# 84 °C sample and held them loud for minutes. The cooler's speed moves the CPU's temperature by
# under 1 °C here (see default.nix), and the CPU throttles itself at that point, so a surge on a
# spike cools nothing; a sustained rise still reaches 255 through the smoothed guard.

FAN_PERIOD_S=5            # the daemon's loop period; the rates below are per loop
FAN_SMOOTH_DIV=6          # EMA weight 1/6 per sample: ~30 s time constant at 5 s
FAN_STEP_UP=6             # at most this much duty per loop toward a higher target (~72 a minute)
FAN_STEP_DOWN=1           # at least this much per loop toward a lower target ...
FAN_DOWN_DIV=16           # ... and 1/16 of the gap when that is more: a load's end winds down in
                          # ~90 s, while the small ripple of a burst pattern moves 1 a loop
FAN_GUARD_FROM=78000      # above this the guard lifts each fan from its cap toward 255 ...
FAN_THROTTLE_PECI=84000   # ... reaching it here: PECI ~= Tctl 95.5, the CPU's throttle point

# fan_interp T T0 P0 T1 P1: linear interpolation of a duty, clamped to [P0, P1] outside [T0, T1].
fan_interp() {
  local t=$1 t0=$2 p0=$3 t1=$4 p1=$5
  if [ "$t" -le "$t0" ]; then echo "$p0"; return; fi
  if [ "$t" -ge "$t1" ]; then echo "$p1"; return; fi
  echo $((p0 + (p1 - p0) * (t - t0) / (t1 - t0)))
}

# fan_smooth EMA SAMPLE: the next smoothed PECI. An empty EMA (the first loop) starts at SAMPLE.
fan_smooth() {
  local ema=$1 sample=$2
  if [ -z "$ema" ]; then echo "$sample"; return; fi
  echo $((ema + (sample - ema) / FAN_SMOOTH_DIV))
}

# fan_targets PECI QUIET: the target duties "COOLER CASE3 CASE6" for a (smoothed) PECI.
#   load (QUIET=0): cooler flat 130 (~1750 RPM); case fans 115 to 50 °C, their caps by 70 °C
#   quiet (QUIET=1): cooler 90 to 55 °C, 130 by 72; case fans 85 to 55 °C, their caps by 75 °C
# Caps: case6 190 (~1560 RPM), case3 235 (~1440 RPM). Above FAN_GUARD_FROM each fan rises from its
# cap toward 255, reaching it at FAN_THROTTLE_PECI (a continuous ramp: nothing to flap).
fan_targets() {
  local t=$1 quiet=$2 d2 d3 d6
  if [ "$quiet" -eq 1 ]; then
    d2=$(fan_interp "$t" 55000 90 72000 130)
    d3=$(fan_interp "$t" 55000 85 75000 235)
    d6=$(fan_interp "$t" 55000 85 75000 190)
  else
    d2=130
    d3=$(fan_interp "$t" 50000 115 70000 235)
    d6=$(fan_interp "$t" 50000 115 70000 190)
  fi
  if [ "$t" -gt "$FAN_GUARD_FROM" ]; then
    d2=$(fan_interp "$t" "$FAN_GUARD_FROM" "$d2" "$FAN_THROTTLE_PECI" 255)
    d3=$(fan_interp "$t" "$FAN_GUARD_FROM" "$d3" "$FAN_THROTTLE_PECI" 255)
    d6=$(fan_interp "$t" "$FAN_GUARD_FROM" "$d6" "$FAN_THROTTLE_PECI" 255)
  fi
  echo "$d2 $d3 $d6"
}

# fan_step PREV TARGET: the duty to write this loop. The target itself on the first loop (empty
# PREV); otherwise PREV moved toward TARGET, never past it: up by at most FAN_STEP_UP, down by
# the larger of FAN_STEP_DOWN and 1/FAN_DOWN_DIV of the gap.
fan_step() {
  local prev=$1 target=$2 down
  if [ -z "$prev" ]; then echo "$target"; return; fi
  if [ "$target" -gt "$prev" ]; then
    echo $((target < prev + FAN_STEP_UP ? target : prev + FAN_STEP_UP))
  else
    down=$(((prev - target) / FAN_DOWN_DIV))
    [ "$down" -ge "$FAN_STEP_DOWN" ] || down=$FAN_STEP_DOWN
    echo $((target > prev - down ? target : prev - down))
  fi
}
