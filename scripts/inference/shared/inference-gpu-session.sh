# shellcheck shell=bash
# A desktop session's VRAM, for the ds4-native launchers (DS4.1-1017 and -1214). Their default SLOTS
# is measured on the headless boot, which leaves no room for what a graphical session (Xorg, a
# browser) keeps on a GPU: on 2026-12-15, 977 MiB of it ran 8,300 Slots out of memory at load and
# 8,150 served (ds41-1214-native runbook). Both launchers gate each GPU at <= 1 GiB in use; these
# size the Slots for whatever of that 1 GiB is still taken.
#
#   inference_gpu_session_mib
#     The most memory any GPU has in use, in MiB, on stdout, once the reading has settled: right
#     after switch-primary.sh stops the previous primary (its wait returns at <= 1 GiB) the
#     driver can still be releasing that engine's memory, and the leftover is no session. Reads
#     every INFERENCE_GPU_SETTLE_SECONDS (1) until a reading is not below the one before, at most
#     INFERENCE_GPU_SETTLE_READS (5) times; prints the last. Returns 1 when nvidia-smi gives no
#     numeric reading.
#
#   inference_session_slots SLOTS SESSION_MIB
#     Pure. SLOTS lowered for a session holding SESSION_MIB on a GPU: a Slot is ~9.4 MiB a GPU
#     (78 Slots = a Lane's ~730 MiB), so it gives up the session's share plus 40 spare (977 MiB
#     -> 144 fewer). Headless (<= 256 MiB: the driver's own) keeps SLOTS.

inference_gpu_session_mib() {
  local reads=${INFERENCE_GPU_SETTLE_READS:-5} pause=${INFERENCE_GPU_SETTLE_SECONDS:-1}
  local prev="" cur="" i
  for ((i = 0; i < reads; i++)); do
    cur="$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits 2>/dev/null | tr -d ' ' | sort -n | tail -1)" || cur=""
    [[ "$cur" =~ ^[0-9]+$ ]] || return 1
    if [ -n "$prev" ] && ((cur >= prev)); then
      break
    fi
    prev=$cur
    if ((i + 1 < reads)); then sleep "$pause"; fi
  done
  echo "$cur"
}

inference_session_slots() {
  local slots=$1 mib=$2
  if ((mib > 256)); then
    echo $((slots - (mib * 10 + 93) / 94 - 40))
  else
    echo "$slots"
  fi
}
