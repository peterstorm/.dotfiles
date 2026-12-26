# shellcheck shell=bash
# The workstation gates the Flare run script (deepseek/ds41-trellismx/run-ds41-trellismx.sh)
# passes before it reserves its GPUs. Source it; it defines functions only.

# The card comfyui.service is pinned to (machines/desktop/comfyui.nix, CUDA_VISIBLE_DEVICES).
HYPERFLARE_COMFYUI_GPU=1

# hyperflare_require_workstation SCRIPT_DIR GPUS: status 0 when desktop can host a
# profile on GPUS (nvidia-smi indexes, comma-separated) now: the declarative GPU power
# limit is pinned in machines/desktop/default.nix (found by walking up from SCRIPT_DIR),
# comfyui.service is not holding one of them, the host has its two cards, and each of
# GPUS is an idle RTX PRO 6000 Blackwell at that power limit. Otherwise status 1 with
# the reason on stderr. A card outside GPUS may be busy: it is not this profile's.
hyperflare_require_workstation() {
  local gpus="$2" nix_gpu_config='' walk_root="$1" declared_gpu_watts row index name memory_total memory_used power_limit
  local -a wanted
  local -A pending=()
  IFS=, read -ra wanted <<<"$gpus"
  for index in "${wanted[@]}"; do pending[$index]=1; done
  ((${#pending[@]} > 0)) || { echo "error: no GPUs named for this profile" >&2; return 1; }
  local -a gpu_rows
  while [[ -z "$nix_gpu_config" && "$walk_root" != "/" ]]; do
    if [[ -f "$walk_root/machines/desktop/default.nix" ]]; then
      nix_gpu_config="$walk_root/machines/desktop/default.nix"
    else
      walk_root="$(dirname "$walk_root")"
    fi
  done
  [[ -n "$nix_gpu_config" ]] || { echo "error: no machines/desktop/default.nix found above $1" >&2; return 1; }
  declared_gpu_watts="$(sed -nE 's/^[[:space:]]*gpuPowerLimitWatts = ([0-9]+);$/\1/p' "$nix_gpu_config" | tail -1)"
  [[ -n "$declared_gpu_watts" ]] || { echo "error: gpuPowerLimitWatts is not pinned in $nix_gpu_config" >&2; return 1; }

  if [ -n "${pending[$HYPERFLARE_COMFYUI_GPU]:-}" ] && systemctl is-active --quiet comfyui.service 2>/dev/null; then
    echo "error: comfyui.service is active; stop it before reserving GPU $HYPERFLARE_COMFYUI_GPU" >&2
    return 1
  fi
  mapfile -t gpu_rows < <(nvidia-smi --query-gpu=index,name,memory.total,memory.used,power.limit --format=csv,noheader,nounits)
  [ "${#gpu_rows[@]}" -eq 2 ] || { echo "error: desktop has exactly two GPUs; found ${#gpu_rows[@]}" >&2; return 1; }
  for row in "${gpu_rows[@]}"; do
    IFS=, read -r index name memory_total memory_used power_limit <<<"$row"
    index="${index//[[:space:]]/}"; name="${name# }"
    [ -n "${pending[$index]:-}" ] || continue
    unset "pending[$index]"
    memory_total="${memory_total//[[:space:]]/}"; memory_used="${memory_used//[[:space:]]/}"
    power_limit="${power_limit//[[:space:]]/}"
    [[ "$name" == *"RTX PRO 6000 Blackwell"* ]] || { echo "error: GPU $index is not an RTX PRO 6000 Blackwell: $name" >&2; return 1; }
    ((memory_total >= 97000)) || { echo "error: GPU $index exposes only ${memory_total} MiB" >&2; return 1; }
    ((memory_used <= 1024)) || { echo "error: GPU $index has ${memory_used} MiB in use; stop every GPU workload" >&2; return 1; }
    awk -v actual="$power_limit" -v declared="$declared_gpu_watts" \
      'BEGIN { exit !(actual >= declared - 0.5 && actual <= declared + 0.5) }' || {
        echo "error: GPU $index power limit is ${power_limit} W; declarative config pins ${declared_gpu_watts} W" >&2
        return 1
      }
  done
  ((${#pending[@]} == 0)) || { echo "error: GPU ${!pending[*]} is not on this host" >&2; return 1; }
}

# hyperflare_require_free_endpoint: status 0 when nothing listens on :8000.
hyperflare_require_free_endpoint() {
  if ss -H -ltn | awk '{print $4}' | grep -Eq '(^|:)8000$'; then
    echo "error: host port 8000 is already listening; use switch-primary.sh to replace the active profile" >&2
    return 1
  fi
}
