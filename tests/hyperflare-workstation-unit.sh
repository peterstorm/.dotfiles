#!/usr/bin/env bash
# Unit tests for the workstation gate the Flare launcher passes before it reserves its GPUs
# (scripts/inference/shared/hyperflare-workstation.sh). nvidia-smi and systemctl are stubbed as
# shell functions: no GPU, no systemd. The rule: a profile answers for the cards it names and for
# no other, so a one-card model runs beside whatever holds the second card, while every defect of
# a named card still refuses the launch.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/shared/hyperflare-workstation.sh
source "$ROOT/scripts/inference/shared/hyperflare-workstation.sh"

failures=0
cases=0
expect() {
  cases=$((cases + 1))
  if [ "$2" != "$3" ]; then
    failures=$((failures + 1))
    printf 'FAIL %s: got %q, expected %q\n' "$1" "$2" "$3" >&2
  fi
}

WATTS="$(sed -nE 's/^[[:space:]]*gpuPowerLimitWatts = ([0-9]+);$/\1/p' "$ROOT/machines/desktop/default.nix")"
CARD="NVIDIA RTX PRO 6000 Blackwell Workstation Edition"
smi_output=""
comfyui=none # the ComfyUI unit that runs
nvidia-smi() { printf '%s\n' "$smi_output"; }
systemctl() { [ "${*: -1}" = "$comfyui" ]; }
# card INDEX USED_MIB [WATTS] [NAME] [TOTAL_MIB]: one nvidia-smi row.
card() { printf '%s, %s, %s, %s, %s.00' "$1" "${4:-$CARD}" "${5:-97887}" "$2" "${3:-$WATTS}"; }
cards() { smi_output="$1"$'\n'"$2"; }
# gate GPUS: "ok", or the reason it refused.
gate() { local err; if err="$(hyperflare_require_workstation "$ROOT/scripts/inference/shared" "$1" 2>&1)"; then echo ok; else echo "$err"; fi; }
verdict() { if [ "$(gate "$1")" = ok ]; then echo ok; else echo refused; fi; }

# --- every combination of cards named, cards busy and ComfyUI ---------------------
for gpus in 0 1 0,1 1,0; do
  for used0 in 3 97000; do
    for used1 in 3 97000; do
      for comfyui in none "${INFERENCE_COMFYUI_UNITS[@]}"; do
        cards "$(card 0 "$used0")" "$(card 1 "$used1")"
        want=ok
        [[ "$gpus" == *0* && "$used0" != 3 ]] && want=refused
        [[ "$gpus" == *1* && ("$used1" != 3 || "$comfyui" != none) ]] && want=refused
        expect "GPUs $gpus with $used0/$used1 MiB in use, comfyui $comfyui" "$(verdict "$gpus")" "$want"
      done
    done
  done
done
comfyui=none

# --- a refusal names its cause -----------------------------------------------------
cards "$(card 0 97000)" "$(card 1 3)"
expect "a busy card is named" "$(gate 0,1)" "error: GPU 0 has 97000 MiB in use; stop every GPU workload"
cards "$(card 0 3)" "$(card 1 3)"
for comfyui in "${INFERENCE_COMFYUI_UNITS[@]}"; do
  expect "$comfyui is named with its card" "$(gate 0,1)" "error: $comfyui is active; stop it before reserving GPU 1"
done
comfyui=none

# --- ComfyUI's units and card are comfyui.nix's -----------------------------------
expect "every unit comfyui.nix gives a card, and no other, is one the gate asks about" \
  "$(awk '$1 ~ /^systemd\.services\./ { unit = substr($1, 18) } $1 == "CUDA_VISIBLE_DEVICES" { gsub(/[";]/, "", $3); print unit ".service", $3 }' \
    "$ROOT/machines/desktop/comfyui.nix" | sort)" \
  "$(printf "%s $INFERENCE_COMFYUI_GPU\n" "${INFERENCE_COMFYUI_UNITS[@]}" | sort)"

# --- a defect counts on a named card only ------------------------------------------
declare -A defect=([power]="3 $((WATTS + 50))" [model]="3 $WATTS|NVIDIA RTX 5090" [memory]="3 $WATTS||32000")
for kind in "${!defect[@]}"; do
  IFS='|' read -r used_watts name total <<<"${defect[$kind]}"
  # shellcheck disable=SC2086 # "USED WATTS" is two arguments
  bad="$(card 1 $used_watts "$name" "$total")"
  cards "$(card 0 3)" "$bad"
  expect "a card 1 of the wrong $kind refuses a two-card profile" "$(verdict 0,1)" refused
  expect "a card 1 of the wrong $kind is not a one-card profile's" "$(verdict 0)" ok
done

# --- fail closed --------------------------------------------------------------------
cards "$(card 0 3)" "$(card 1 3)"
expect "a card desktop does not have is refused" "$(gate 2)" "error: GPU 2 is not on this host"
expect "no cards named is refused" "$(gate "")" "error: no GPUs named for this profile"
smi_output="$(card 0 3)"
expect "a host that lost a card is refused, even for the other one" "$(gate 0)" "error: desktop has exactly two GPUs; found 1"
expect "a checkout without the declared power limit is refused" \
  "$(hyperflare_require_workstation / 0 2>&1 || true)" "error: no machines/desktop/default.nix found above /"

if [ "$failures" -ne 0 ]; then
  echo "hyperflare workstation unit: $failures of $cases cases FAILED" >&2
  exit 1
fi
echo "hyperflare workstation unit: PASS ($cases cases)"
