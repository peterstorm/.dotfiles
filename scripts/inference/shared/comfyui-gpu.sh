# shellcheck shell=bash
# Which card ComfyUI holds, for every launcher that reserves it. Source it; it defines the two
# constants and one function.
#
# Unlike the memory a card has in use, which the profile a switch is about to stop may own, a running
# ComfyUI is known to be in the way before anything stops. So the launchers check it in their
# --preflight too, and the switchers refuse while the current model keeps serving.

# The card, and every unit pinned to it (machines/desktop/comfyui.nix, CUDA_VISIBLE_DEVICES;
# tests/hyperflare-workstation-unit.sh holds this list to that file).
INFERENCE_COMFYUI_GPU=1
INFERENCE_COMFYUI_UNITS=(comfyui.service comfyui-qwen21.service)

# inference_require_comfyui_off GPUS: status 0 unless a running ComfyUI holds one of GPUS (nvidia-smi
# indexes, comma-separated); then status 1, naming the unit on stderr.
inference_require_comfyui_off() {
  local unit
  [[ ",$1," == *",$INFERENCE_COMFYUI_GPU,"* ]] || return 0
  for unit in "${INFERENCE_COMFYUI_UNITS[@]}"; do
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      echo "error: $unit is active; stop it before reserving GPU $INFERENCE_COMFYUI_GPU" >&2
      return 1
    fi
  done
}
