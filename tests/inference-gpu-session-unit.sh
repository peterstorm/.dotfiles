#!/usr/bin/env bash
# Unit test for scripts/inference/shared/inference-gpu-session.sh: the pure Slot sizing for a desktop
# session's VRAM, and the settled reading behind it. A fake nvidia-smi on PATH plays a scripted
# sequence of readings (one line per call, the max GPU's MiB); no GPU is needed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/shared/inference-gpu-session.sh
source "$ROOT/scripts/inference/shared/inference-gpu-session.sh"

failures=0
check() {
  if [ "$2" != "$3" ]; then
    failures=$((failures + 1))
    echo "FAIL $1: expected '$3', got '$2'" >&2
  fi
}

# --- inference_session_slots (pure) ----------------------------------------------
# The measured point: 977 MiB of session at the 4-Lane default 8,294 serves 8,150 (144 fewer).
check "977 MiB session" "$(inference_session_slots 8294 977)" 8150
check "headless driver share keeps SLOTS" "$(inference_session_slots 8294 256)" 8294
check "just above headless lowers" "$(inference_session_slots 8294 257)" "$((8294 - (2570 + 93) / 94 - 40))"
check "the gate's full 1 GiB" "$(inference_session_slots 8294 1024)" "$((8294 - (10240 + 93) / 94 - 40))"
# Monotone: more session VRAM never leaves more Slots.
prev=999999
for mib in 0 100 256 257 300 500 700 977 1024; do
  s="$(inference_session_slots 8294 "$mib")"
  ((s <= prev)) || { failures=$((failures + 1)); echo "FAIL monotone at $mib MiB: $s > $prev" >&2; }
  prev=$s
done

# --- inference_gpu_session_mib (settled reading) ---------------------------------
fake="$(mktemp -d)"
trap 'rm -rf "$fake"' EXIT
cat >"$fake/nvidia-smi" <<'EOF'
#!/usr/bin/env bash
# Plays $FAKE_READINGS one line per call; prints GPU 0 at that value, GPU 1 at a fixed low one.
n="$(cat "$FAKE_STATE" 2>/dev/null || echo 0)"
echo $((n + 1)) >"$FAKE_STATE"
v="$(sed -n "$((n + 1))p" "$FAKE_READINGS")"
[ -n "$v" ] || v="$(tail -1 "$FAKE_READINGS")"
[ "$v" = none ] && exit 9
printf '%s\n 3\n' "$v"
EOF
chmod +x "$fake/nvidia-smi"
export PATH="$fake:$PATH" FAKE_READINGS="$fake/readings" FAKE_STATE="$fake/state" INFERENCE_GPU_SETTLE_SECONDS=0

play() { printf '%s\n' "$@" >"$FAKE_READINGS"; rm -f "$FAKE_STATE"; }
calls() { cat "$FAKE_STATE"; }

play 800 400 3 3
check "a draining engine settles to the floor" "$(inference_gpu_session_mib)" 3
check "  ...and stops once the reading holds" "$(calls)" 4

play 977 977
check "a desktop session reads as itself" "$(inference_gpu_session_mib)" 977
check "  ...after two reads" "$(calls)" 2

play 977 980
check "a session that grows is still settled" "$(inference_gpu_session_mib)" 980

play 900 800 700 600 500 400 300
check "a reading still falling stops at the read cap" "$(inference_gpu_session_mib)" 500
check "  ...after INFERENCE_GPU_SETTLE_READS (5) reads" "$(calls)" 5

play none
if inference_gpu_session_mib >/dev/null; then
  failures=$((failures + 1)); echo "FAIL no reading must return 1" >&2
fi

if ((failures > 0)); then
  echo "inference-gpu-session-unit: $failures failure(s)" >&2
  exit 1
fi
echo "PASS: inference-gpu-session (Slot sizing pure and monotone; reading settles past a draining engine, capped, fails on no reading)"
