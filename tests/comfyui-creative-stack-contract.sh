#!/usr/bin/env bash
# Static and pure-function contract for the Nix-managed creative stack.
# shellcheck disable=SC2016 # Assertions intentionally match literal source.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODULE="$ROOT/machines/desktop/comfyui.nix"
DESKTOP="$ROOT/machines/desktop/default.nix"
NODE="$ROOT/comfyui/custom_nodes/muse_glimmer_prompt/__init__.py"
NODE_TEST="$ROOT/tests/test_muse_glimmer_prompt.py"
PERSISTENT_HISTORY_NODE="$ROOT/comfyui/custom_nodes/persistent_output_history/__init__.py"
PERSISTENT_HISTORY_TEST="$ROOT/tests/test_persistent_output_history.py"
DOWNLOAD="$ROOT/scripts/comfyui/download-krea2-models.sh"
KLEIN_DOWNLOAD="$ROOT/scripts/comfyui/download-krea2-flux-klein-models.sh"
REALISM_DOWNLOAD="$ROOT/scripts/comfyui/download-krea2-realism-lora.sh"
WORKFLOW_BUILDER="$ROOT/scripts/comfyui/build-krea2-composed-workflows.py"
PIXAROMA_STATE="$ROOT/scripts/comfyui/pixaroma_workflow_state.py"
PIXAROMA_STATE_TEST="$ROOT/tests/test_pixaroma_workflow_state.py"
CONTEST_BUILDER="$ROOT/scripts/comfyui/build-contest-production-workflows.py"
CONTEST_BUILDER_TEST="$ROOT/tests/test_contest_workflow_builder.py"
H3_DOWNLOAD="$ROOT/scripts/comfyui/download-minimax-h3-models.sh"
MUSIC3_DOWNLOAD="$ROOT/scripts/comfyui/download-minimax-music3-models.sh"
UPSCALER_DOWNLOAD="$ROOT/scripts/comfyui/download-image-upscaler-models.sh"
UPSCALER_TEST="$ROOT/tests/image-upscaler-contract.sh"
DIRECTOR_TEST="$ROOT/tests/minimax-h3-director-contract.sh"
BLENDER_REF2VA_TEST="$ROOT/tests/minimax-h3-blender-ref2va-workflows-contract.sh"
MUSE_SHEET_TEST="$ROOT/tests/muse-character-sheet-workflows-contract.sh"
RESIZE_TEST="$ROOT/tests/h3-motion-context-resize-contract.sh"
MOTION_CONTEXT_TEST="$ROOT/tests/minimax-h3-motion-context-contract.sh"
FUN_CONTROL_TEST="$ROOT/tests/minimax-h3-fun-controlnet-contract.sh"
SINGULARITY_TEST="$ROOT/tests/minimax-h3-singularity-workflows-contract.sh"
CREATIVE_PHASE="$ROOT/scripts/comfyui/creative-model-phase.sh"
H3_PHASE="$ROOT/scripts/comfyui/h3-model-phase.sh"
ACTIVATE="$ROOT/scripts/comfyui/activate-creative-stack.sh"
RUNBOOK="$ROOT/scripts/inference/runbooks/comfyui-krea2-minimax-h3-muse-runbook.md"
H3_RUNBOOK="$ROOT/scripts/inference/runbooks/local-ai-video-script-runbook.md"
ASSETS_RUNBOOK="$ROOT/scripts/inference/runbooks/comfyui-assets-library.md"
TRANSITION_TEST="$ROOT/tests/creative-stack-transitions-contract.sh"
DOWNLOAD_TEST="$ROOT/tests/model-download-verification-contract.sh"
CREATIVE_PHASE_TEST="$ROOT/tests/creative-model-phase-contract.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

contains() {
  local file="$1" text="$2"
  grep -Fq -- "$text" "$file" || fail "$file does not contain: $text"
}

absent() {
  local file="$1" text="$2"
  if grep -Fq -- "$text" "$file"; then
    fail "$file must not contain: $text"
  fi
}

for file in "$MODULE" "$DESKTOP" "$NODE" "$NODE_TEST" "$PERSISTENT_HISTORY_NODE" "$PERSISTENT_HISTORY_TEST" "$DOWNLOAD" "$KLEIN_DOWNLOAD" "$REALISM_DOWNLOAD" "$WORKFLOW_BUILDER" "$PIXAROMA_STATE" "$PIXAROMA_STATE_TEST" "$CONTEST_BUILDER" "$CONTEST_BUILDER_TEST" "$H3_DOWNLOAD" "$MUSIC3_DOWNLOAD" "$UPSCALER_DOWNLOAD" "$UPSCALER_TEST" "$DIRECTOR_TEST" "$BLENDER_REF2VA_TEST" "$MUSE_SHEET_TEST" "$RESIZE_TEST" "$MOTION_CONTEXT_TEST" "$FUN_CONTROL_TEST" "$SINGULARITY_TEST" "$CREATIVE_PHASE" "$H3_PHASE" "$ACTIVATE" "$RUNBOOK" "$H3_RUNBOOK" "$ASSETS_RUNBOOK" "$TRANSITION_TEST" "$DOWNLOAD_TEST" "$CREATIVE_PHASE_TEST"; do
  [[ -f "$file" ]] || fail "missing $file"
done
for file in "$NODE_TEST" "$PERSISTENT_HISTORY_TEST" "$DOWNLOAD" "$KLEIN_DOWNLOAD" "$REALISM_DOWNLOAD" "$WORKFLOW_BUILDER" "$PIXAROMA_STATE" "$PIXAROMA_STATE_TEST" "$CONTEST_BUILDER" "$CONTEST_BUILDER_TEST" "$H3_DOWNLOAD" "$MUSIC3_DOWNLOAD" "$UPSCALER_DOWNLOAD" "$UPSCALER_TEST" "$DIRECTOR_TEST" "$BLENDER_REF2VA_TEST" "$MUSE_SHEET_TEST" "$RESIZE_TEST" "$MOTION_CONTEXT_TEST" "$FUN_CONTROL_TEST" "$SINGULARITY_TEST" "$CREATIVE_PHASE" "$H3_PHASE" "$ACTIVATE" "$TRANSITION_TEST" "$DOWNLOAD_TEST" "$CREATIVE_PHASE_TEST"; do
  [[ -x "$file" ]] || fail "$file is not executable"
done
bash -n "$DOWNLOAD"
bash -n "$KLEIN_DOWNLOAD"
bash -n "$REALISM_DOWNLOAD"
bash -n "$H3_DOWNLOAD"
bash -n "$MUSIC3_DOWNLOAD"
bash -n "$UPSCALER_DOWNLOAD"
bash "$DIRECTOR_TEST"
bash "$BLENDER_REF2VA_TEST"
bash "$MUSE_SHEET_TEST"
bash "$RESIZE_TEST"
bash "$MOTION_CONTEXT_TEST"
bash "$FUN_CONTROL_TEST"
bash "$SINGULARITY_TEST"
bash -n "$CREATIVE_PHASE"
bash -n "$H3_PHASE"
bash -n "$ACTIVATE"
nix-instantiate --parse "$MODULE" >/dev/null

# Nix owns a binary-CUDA ComfyUI runtime and an immutable custom-node path.
contains "$DESKTOP" './comfyui.nix'
contains "$MODULE" 'cuda-bindings = prev.cuda-bindings.override {'
contains "$MODULE" '(prev.torch-bin.override {'
contains "$MODULE" 'pythonRelaxDeps = (old.pythonRelaxDeps or [ ]) ++ [ "setuptools" ];'
contains "$MODULE" 'triton = prev.triton-bin.override {'
contains "$MODULE" 'torchvision = prev.torchvision-bin.override {'
contains "$MODULE" '(prev.torchaudio-bin.override {'
contains "$MODULE" 'torchaudio-2.11.0%2Bcu130-cp314-cp314-manylinux_2_28_x86_64.whl'
contains "$MODULE" 'sha256-N4tJZxtYERSi0l1Ako8SoVCHL+rfEWaaY/Vz6Bx4AZo='
contains "$MODULE" 'binaryCudaPackages = pkgs.cudaPackages_13.overrideScope ('
contains "$MODULE" 'cudaPackages = binaryCudaPackages;'
contains "$MODULE" '(pkgs.lib.cmakeBool "NVSHMEM_BUILD_TESTS" false)'
contains "$MODULE" '(pkgs.lib.cmakeBool "NVSHMEM_BUILD_EXAMPLES" false)'
contains "$MODULE" 'pkgs.comfyui.override'
# comfyui.service stays on the 0.34.0 legacy build: 0.37.0's asset-catalog
# migration would discard the existing assets' manual metadata. 0.37.0 serves only
# the separate, manually started Qwen Image 2.1 unit on :8189.
contains "$MODULE" 'legacyComfyui = comfyui.overrideAttrs'
contains "$MODULE" 'version = "0.34.0";'
contains "$MODULE" 'rev = "12d5279438bfefc058a269eae805ceab6047777f";'
contains "$MODULE" 'hash = "sha256-pW02gtrtWkoPabYe6Q/gicNRM65JRYsc7vtaY1m6H1M=";'
contains "$MODULE" '${legacyComfyui}/bin/comfyui'
contains "$MODULE" 'version = "0.37.0";'
contains "$MODULE" 'rev = "73c9bad4d21e7addbe1d13bc92eee0f1431b017d";'
contains "$MODULE" 'hash = "sha256-hfpoQsu8xzKHCy2Qqw2BMGsorwizJEuhKXWjUUJzTHs=";'
contains "$MODULE" 'systemd.services.comfyui-qwen21 = {'
contains "$MODULE" '${comfyui}/bin/comfyui'
contains "$MODULE" '--port 8189'
# The Python closure both builds share.
contains "$MODULE" 'version = "0.2.35";'
contains "$MODULE" 'rev = "b2a2972ac68c395bbda8ad9030e8ae1089287815";'
contains "$MODULE" 'version = "1.52.7";'
contains "$MODULE" '(templateArtifact "comfyui-workflow-templates" "0.11.66"'
contains "$MODULE" 'templateArtifact "comfyui-workflow-templates-json" "0.1.92"'
contains "$MODULE" 'templateArtifact "comfyui-workflow-templates-core" "0.3.357"'
contains "$MODULE" 'templateArtifact "comfyui-workflow-templates-media-assets-01" "0.1.47"'
contains "$MODULE" 'version = "0.5.12";'
contains "$MODULE" 'version = "0.5.5";'
contains "$MODULE" 'CUDA_VISIBLE_DEVICES = "1";'
contains "$MODULE" '--listen 127.0.0.1'
contains "$MODULE" '--port 8188'
contains "$MODULE" '"${pkgs.coreutils}/bin/install -d -m 0700 /var/lib/comfyui/user"'
contains "$MODULE" 'installCreativeWorkflows'
contains "$MODULE" 'install_versioned_workflow_dir "$muse_sheet_krea2_staging" "$muse_sheet_krea2_dir"'
contains "$MODULE" 'install_versioned_workflow_dir "$muse_sheet_klein_staging" "$muse_sheet_klein_dir"'
contains "$MODULE" 'install_versioned_workflow_dir "$h3_motion_context_resize_staging" "$h3_motion_context_resize_dir"'
absent "$MODULE" 'mv "$muse_sheet_krea2_staging" "$muse_sheet_krea2_dir"'
absent "$MODULE" 'mv "$muse_sheet_klein_staging" "$muse_sheet_klein_dir"'
absent "$MODULE" 'mv "$h3_motion_context_resize_staging" "$h3_motion_context_resize_dir"'
contains "$MODULE" '--database-url sqlite:////var/lib/comfyui/user/comfyui.db'
contains "$MODULE" '--enable-assets'
contains "$MODULE" '--reserve-vram 8'
contains "$MODULE" 'declarative_nodes.custom_nodes = toString declarativeNodes;'
contains "$MODULE" 'rev = "bdfa8b267fdb13730868d435b277dcfe696ec083";'
# The Krea2T enhancer's repository was deleted; its pinned tree is vendored, held to
# the hash the GitHub fetch carried.
contains "$MODULE" 'capitan01R/ComfyUI-Krea2T-Enhancer (MIT) at a01434a0d7a77eba1899116ce2b52ffab5584e91'
contains "$MODULE" 'path = ../../comfyui/custom_nodes/ComfyUI-Krea2T-Enhancer;'
contains "$MODULE" 'sha256 = "sha256-UuDjX2neQkFcGvL9V6nXSSTYfyiu9VhgmuX9/EySo5M=";'
[[ -f "$ROOT/comfyui/custom_nodes/ComfyUI-Krea2T-Enhancer/__init__.py" ]] || fail "the vendored Krea2T enhancer is missing"
contains "$MODULE" 'module.krea2t_enhancer_wrapper('
contains "$MODULE" 'assert received_args == args'
contains "$MODULE" 'assert received_kwargs == {"marker": marker}'
contains "$MODULE" 'rev = "c1aaee4f6a41a69563eab50e51cd1ef7347f22e9";'
contains "$MODULE" 'rev = "3394e44afea04ed0188fb37b21f0d9952469766b";'
contains "$MODULE" 'rev = "3f20054214fec9f9234fd3841ae6f1e4287948f6";'
contains "$MODULE" 'repo = "ComfyUI-VideoHelperSuite";'
contains "$MODULE" 'rev = "115de7a9d9e34410cffb9ecfd268e993b11a50fb";'
contains "$MODULE" 'hash = "sha256-NgKlqrLOiCoFusVixdDPKYFs1rx4X48TxzVSObxrgl8=";'
contains "$MODULE" 'ln -s ${videoHelperSuiteNode} "$out/ComfyUI-VideoHelperSuite"'
contains "$MODULE" 'repo = "ComfyUI-MMH3Tools";'
contains "$MODULE" 'rev = "7194baedb1cfeb6b55d0797a3af849b73a69c6c2";'
contains "$MODULE" 'hash = "sha256-BhZt+97AaWvSTYTJW6U4agH1N+4YzrCYYwrO9pyS35o=";'
contains "$MODULE" 'pkgs.runCommand "comfyui-mmh3tools-0.87.0-compatible"'
contains "$MODULE" 'from comfy_extras.nodes_minimax_h3 import _encode_ref_audio'
contains "$MODULE" 'vae_sample_rate = getattr(audio_vae, "audio_sample_rate", 32000)'
contains "$MODULE" 'ln -s ${mmh3ToolsNode} "$out/ComfyUI-MMH3Tools"'
contains "$MODULE" 'repo = "Comfyui_Minimax_h3_latent_Upscaler";'
contains "$MODULE" 'rev = "d7c01b9011f2e8439493f6c02c29995a27df276f";'
contains "$MODULE" 'hash = "sha256-QIvU/ioTPw00AzoGsw3h7Y3Pbn7g9gyXWTvdhYULUHk=";'
contains "$MODULE" 'ln -s ${minimaxH3LatentUpscalerNode} "$out/Comfyui_Minimax_h3_latent_Upscaler"'
contains "$MODULE" 'rev = "4490bd1f482e026674543386bb2a4d176da245b9";'
contains "$MODULE" 'hash = "sha256-6nsqFflLw9vYH/du35ET46fdAm1NMjjTe2bA8JmaBE4=";'
contains "$MODULE" 'ComfyUI-SeedVR2_VideoUpscaler'
contains "$MODULE" 'image-upscaler-qualification-v1-workflows'
contains "$MODULE" '00 Lanczos 4x - Zero Hallucination Control.json'
contains "$MODULE" '04 SeedVR2 7B FP16 - Natural 4K.json'
contains "$MODULE" 'downloadImageUpscalerModels'
contains "$MODULE" 'sha256-Krz3Jke8aQyFkmFkS2EwN9/HHNbCdVUZhh1lA89///I='
contains "$MODULE" 'krea2-flux2-klein9b-bf16-workflow'
contains "$MODULE" 'flux-2-klein-9b-bf16.safetensors'
contains "$MODULE" 'qwen_3_8b_bf16.safetensors'
contains "$MODULE" 'famegrid_standard_krea2_bf16.safetensors'
contains "$MODULE" 'ultra_real_krea2_v2_bf16.safetensors'
contains "$MODULE" 'DetailDaemonSamplerNode'
contains "$MODULE" 'minimax-h3-production-bf16-workflows'
contains "$MODULE" '01 MiniMax H3 BF16 FL2VA - First Frame Production.json'
contains "$MODULE" '02 MiniMax H3 BF16 REF2VA - Character References Production.json'
contains "$MODULE" 'creative-model-phase prepare h3-fl2va'
contains "$MODULE" 'creative-model-phase prepare h3-ref2va'
contains "$MODULE" 'forbidden Krea, practical H3, Turbo, mutable link, or Manager dependency'
contains "$MODULE" 'creativeModelPhase'
contains "$MODULE" 'h3ModelPhase'
contains "$MODULE" 'minimax-music3-full-quality-workflow'
contains "$MODULE" '01 MiniMax Music 3 - Full Quality FP16 DiT + BF16 Encoder.json'
contains "$MODULE" 'minimax_music3_dit_fp16.safetensors'
contains "$MODULE" 'minimax_music3_text_encoder_bf16.safetensors'
contains "$MODULE" 'minimax_music3_dav.safetensors'
contains "$MODULE" 'creative-model-phase prepare music3'
contains "$MODULE" 'forbidden lower-quality selector, mutable model URL, or Manager dependency in Music 3 workflow'
contains "$MODULE" 'krea2-single-view-character-bf16-workflow'
contains "$MODULE" 'build-krea2-composed-workflows.py'
contains "$MODULE" 'PYTHONPATH=${../../scripts/comfyui}'
contains "$MODULE" 'Krea 2 Single-View Character + Optional Realism and FLUX.2 Klein 9B BF16.json'
contains "$MODULE" 'Krea 2 Three-Panel Character Sheet BF16.json'
contains "$MODULE" 'krea2-max-quality-bf16-workflows'
contains "$MODULE" '01 Krea 2 RAW BF16 - Maximum Quality Text to Image.json'
contains "$MODULE" '02 Krea 2 RAW BF16 - Maximum Quality Single-View Identity.json'
contains "$MODULE" '03 Krea 2 RAW BF16 - Maximum Quality Three-Panel Identity.json'
contains "$MODULE" '04 Krea 2 RAW BF16 to FLUX.2 Klein 9B BF16 - Maximum Quality.json'
contains "$MODULE" 'contest-production-bf16-workflows'
contains "$MODULE" 'build-contest-production-workflows.py'
contains "$CONTEST_BUILDER" '21 H3 REF2VA Character and World References - BF16 Production.json'
contains "$MODULE" 'contest_dir="$user_workflows/contest-production-bf16"'
contains "$MODULE" 'contest_staging="$user_workflows/.contest-production-bf16.new"'
contains "$MODULE" 'for source in ${contestProductionWorkflows}/workflows/*.json; do'
contains "$MODULE" 'test "$(find "$out/workflows" -type f -name '\''*.json'\'' | wc -l)" -eq 21'
contains "$MODULE" '--single-view "$identity"'
contains "$MODULE" '--three-panel "$identity"'
contains "$MODULE" '--quality-tier raw'
contains "$MODULE" '"krea2_raw_bf16.safetensors"'
contains "$MODULE" '.widgets_values[2]) = 52'
contains "$MODULE" '.widgets_values[3]) = 3.5'
contains "$MODULE" 'krea_max_dir="$user_workflows/krea2-max-quality-bf16"'
contains "$MODULE" 'krea_max_staging="$user_workflows/.krea2-max-quality-bf16.new"'
contains "$MODULE" 'for source in ${kreaMaxQualityWorkflows}/workflows/*.json; do'
contains "$MODULE" 'test "$(find "$out/workflows" -type f -name '\''*.json'\'' | wc -l)" -eq 2'
contains "$MODULE" 'krea2/krea2_identity_edit_v1_2.safetensors'
contains "$MODULE" 'OPTIONAL realism — both LoRAs bypassed by default'
contains "$MODULE" 'Identity QA — reject drift before approving'
contains "$MODULE" 'forbidden lower-precision selector, credential, mutable link, or inactive dependency'
contains "$MODULE" 'Rh-Comfy-Auth'
contains "$MODULE" 'Ep24%20Workflows.zip'
contains "$MODULE" 'sha256-blHzYOgYmMSnmZoACIhFBwaYCHfb4djm6qTyOmlHYX0='  # Pixaroma's 2026-11 re-upload
contains "$MODULE" 'pixaroma-ep24-krea2-bf16-workflows'
contains "$MODULE" '1a. Krea 2 Text to Image - Simple.json'
contains "$MODULE" '2d. Krea 2 Text to Image - 2K.json'
contains "$MODULE" 'test "$(${pkgs.findutils}/bin/find "$source_root" -type f -name '\''*.json'\'' | wc -l)" -eq 11'
contains "$MODULE" 'test "$(${pkgs.findutils}/bin/find "$source_root" -type f -name '\''3u.*.json'\'' | wc -l)" -eq 3'
contains "$MODULE" '"Krea 2 Style LoRA (core)"'
contains "$MODULE" '"LoraLoaderModelOnly"'
contains "$MODULE" '"krea2_kidsdrawing.safetensors", "krea2_vintagetarot.safetensors"'
contains "$MODULE" '3a. Krea 2 Text to Image - 2K - Abliterated BF16.json'
contains "$MODULE" '3b. Krea 2 Text to Image + Extra Pass + Prompt Enhancer - Abliterated BF16.json'
contains "$MODULE" '3c. Krea 2 Text to Image + Prompt Enhancer - Abliterated BF16.json'
contains "$MODULE" '3d. Krea 2 Text to Image + Prompt Enhancer + FLUX.2 Klein Realism - Abliterated BF16.json'
contains "$MODULE" '--prompt-enhancer "$prompt_enhancer"'
contains "$MODULE" 'huihui_qwen3vl_4b_abliterated_bf16.safetensors'
contains "$MODULE" 'fp8|int8|rgthree|resolve/main|tree/main|uncensored|unrestricted|krea2RealVae'
contains "$MODULE" 'test "$(${pkgs.findutils}/bin/find "$out/workflows" -type f -name '\''*.json'\'' | wc -l)" -eq 12'
contains "$MODULE" 'Ep29%20Workflows.zip'
contains "$MODULE" 'sha256-DV0WoYk/S9zdMEKOWaCfj5Uru0YDpzea6XLLTwcZWbM='
contains "$MODULE" 'Ep30%20Workflows.zip'
contains "$MODULE" 'sha256-YuixZNu+TymW40wqguwUmN3sMnlzekiyiO5SxAAxWXc='
contains "$MODULE" 'test "$(find "$out/workflows" -type f -name '\''*.json'\'' | wc -l)" -eq 8'
contains "$MODULE" 'test "$(find "$out/media" -type f | wc -l)" -eq 11'
contains "$MODULE" '"minimax_h3_fl2va_bf16.safetensors"'
contains "$MODULE" '"minimax_h3_ref2va_bf16.safetensors"'
contains "$MODULE" '"qwen3vl_32b_minimax_h3_bf16.safetensors"'
contains "$MODULE" 'select(.type == "KSampler") | .widgets_values[2]) = 50'
contains "$MODULE" '! -path '\''*/Low Vram/*'\'''
contains "$MODULE" '! -path '\''*/4. Generate Image H3 (fl2va)/*'\'''
contains "$MODULE" 'test "$(find "$out/workflows" -type f -name '\''*.json'\'' | wc -l)" -eq 7'
contains "$MODULE" 'test "$(find "$out/media" -type f | wc -l)" -eq 6'
contains "$MODULE" 'grep -RohF '\''krea2\\krea2_turbo_int8_convrot.safetensors'\'''
contains "$MODULE" 'grep -RohF '\''qwen3-vl-4b-heretic_int8.safetensors'\'''
contains "$MODULE" 'python3 ${../../scripts/comfyui/pixaroma_workflow_state.py} "$workflow"'
contains "$MODULE" '(.properties.loraLoaderState | fromjson) == .widgets_values[0]'
contains "$MODULE" '--replace-warn '\''krea2_turbo_fp8_scaled.safetensors'\'' '\''krea2_turbo_bf16.safetensors'\'''
contains "$MODULE" '--replace-warn '\''qwen3-vl-4b-heretic_int8.safetensors'\'' '\''qwen3vl_4b_bf16.safetensors'\'''
contains "$MODULE" '--replace-warn '\''krea2_turbo_int8_convrot.safetensors'\'' '\''krea2_turbo_bf16.safetensors'\'''
contains "$MODULE" '--replace-warn '\''qwen3-vl-4b-heretic_int8'\'' '\''qwen3vl_4b_bf16'\'''
contains "$MODULE" '--replace-warn '\''>12.2 GB<'\'' '\''>24.5 GB<'\'''
contains "$MODULE" 'resolve/89e9e7a09ee2e5c9331e952063d79b1b8a703280/'
contains "$MODULE" 'resolve/827dab8588b6cb261cf9ae580c417bc068740b7f/'
contains "$MODULE" 'resolve/28dc0129b4c7c16304bc2ed3697c9437ae8ac2f3/'
contains "$MODULE" 'qwen3-vl-8b-heretic-1.3.0-int8convrot|craftingmod|resolve/main|tree/main'
contains "$MODULE" 'pythonPackages.hf-xet'
contains "$MODULE" 'modelSubdirectories = ['
contains "$MODULE" 'modelPathEntries = builtins.listToAttrs ('
contains "$MODULE" '// modelPathEntries;'
contains "$MODULE" '++ map (directory: "d /models/comfyui/${directory} 0750 peterstorm users - -") modelSubdirectories;'
contains "$MODULE" 'qualified-comfyui-workflow-templates-json-0.1.37'
contains "$MODULE" 'hash = "sha256-Iod2Kh8he/cSBt7l/xf+rxPpbabARESFn1Zxmgjr5Ps=";'
contains "$MODULE" 'Newer templates silently inserted active Turbo LoRAs into H3 graphs'
contains "$MODULE" 'source_root=${qualifiedWorkflowTemplatesJson}/templates'
contains "$MODULE" 'pkgs.gnugrep'
contains "$MODULE" 'forbidden Episode 24 model, node, or mutable link'
contains "$MODULE" 'forbidden Episode 29 practical selector or unsupported node'
contains "$MODULE" 'forbidden Episode 30 lower-precision selector or mutable link'
absent "$MODULE" '! grep -RqiE'
contains "$MODULE" 'video_minimax_h3_t2v.json video_minimax_h3_bf16_t2v.json'
contains "$MODULE" 'video_minimax_h3_i2v.json video_minimax_h3_bf16_i2v.json'
contains "$MODULE" 'video_minimax_h3_r2v.json video_minimax_h3_bf16_r2v.json'
contains "$MODULE" 'image_krea2_turbo_bf16_image_style_reference.json'
contains "$MODULE" '"krea2_turbo_bf16.safetensors"'
contains "$MODULE" '"qwen3vl_4b_bf16.safetensors"'
contains "$MODULE" 'krea2_turbo_(int8|fp8)|qwen3vl_4b_fp8'
contains "$MODULE" '"minimax_h3_fl2va_bf16.safetensors"'
contains "$MODULE" '"minimax_h3_ref2va_bf16.safetensors"'
contains "$MODULE" '"qwen3vl_32b_minimax_h3_bf16.safetensors"'
contains "$MODULE" 'select(.type? == "BasicScheduler") | .widgets_values[1]) = 50'
contains "$MODULE" 'resolve/e5ea8b4dd7f38f348b138eb0fe29f92c0e367e96/'
contains "$MODULE" 'resolve/dc559027db79c174125df4d827db55cd11178860/'
contains "$MODULE" 'test "$(${pkgs.findutils}/bin/find "$out" -type f -name '\''*.json'\'' | wc -l)" -eq 54'
contains "$MODULE" 'ep24_dir="$user_workflows/pixaroma-ep24-krea2-bf16"'
contains "$MODULE" 'ep29_dir="$user_workflows/pixaroma-ep29-h3-bf16"'
contains "$MODULE" 'ep30_dir="$user_workflows/pixaroma-ep30"'
contains "$MODULE" 'klein_dir="$user_workflows/krea2-flux2-klein9b-bf16"'
contains "$MODULE" 'character_dir="$user_workflows/krea2-character-sheet-bf16"'
contains "$MODULE" 'h3_production_dir="$user_workflows/minimax-h3-production-bf16"'
contains "$MODULE" 'music3_dir="$user_workflows/minimax-music3-full-quality"'
contains "$MODULE" 'upscaler_dir="$user_workflows/image-upscaler-qualification-v1"'
contains "$MODULE" 'h3_safe_upscaler_dir="$user_workflows/minimax-h3-upscaler-local-safe"'
contains "$MODULE" 'blocked_h3_upscaler_dir="$user_workflows/minimax-h3-upscaler-research-only"'
contains "$MODULE" 'elite_dir="$user_workflows/creative-suite"'
contains "$MODULE" 'ep24_staging="$user_workflows/.pixaroma-ep24-krea2-bf16.new"'
contains "$MODULE" 'ep29_staging="$user_workflows/.pixaroma-ep29-h3-bf16.new"'
contains "$MODULE" 'ep30_staging="$user_workflows/.pixaroma-ep30.new"'
contains "$MODULE" 'klein_staging="$user_workflows/.krea2-flux2-klein9b-bf16.new"'
contains "$MODULE" 'character_staging="$user_workflows/.krea2-character-sheet-bf16.new"'
contains "$MODULE" 'h3_production_staging="$user_workflows/.minimax-h3-production-bf16.new"'
contains "$MODULE" 'music3_staging="$user_workflows/.minimax-music3-full-quality.new"'
contains "$MODULE" 'upscaler_staging="$user_workflows/.image-upscaler-qualification-v1.new"'
contains "$MODULE" 'h3_safe_upscaler_staging="$user_workflows/.minimax-h3-upscaler-local-safe.new"'
contains "$MODULE" 'elite_staging="$user_workflows/.creative-suite.new"'
contains "$MODULE" '"$ep24_dir" "$ep29_dir" "$ep30_dir" "$klein_dir" "$character_dir"'
contains "$MODULE" '"$h3_production_dir" "$music3_dir"'
contains "$MODULE" '"$upscaler_dir" "$h3_safe_upscaler_dir" "$blocked_h3_upscaler_dir"'
contains "$MODULE" 'mv "$h3_safe_upscaler_staging" "$h3_safe_upscaler_dir"'
contains "$MODULE" 'director_dir="$user_workflows/minimax-h3-director-local-development"'
contains "$MODULE" 'for source in ${minimaxH3DirectorWorkflows}/workflows/*.json; do'
contains "$MODULE" 'ReadOnlyPaths = [ "/models/comfyui" ];'
contains "$MODULE" 'ProtectSystem = "strict";'
absent "$MODULE" 'wantedBy = [ "multi-user.target" ];'
absent "$MODULE" 'comfyui-manager'
# The only mention is the explanatory comment spelling ComfyUI-Manager.
if grep -Eq 'allowedTCPPorts.*8188|8188.*allowedTCPPorts' "$DESKTOP"; then
  fail "desktop firewall exposes unauthenticated ComfyUI port 8188"
fi

# Prompt-author credentials stay out of workflows and request bodies.
contains "$NODE" 'MUSE_GLIMMER_API_KEY_FILE'
contains "$NODE" 'mode & 0o077'
contains "$NODE" '"reasoning_effort": reasoning_strength,'
contains "$NODE" '"enable_thinking": True,'
contains "$NODE" '"preserve_thinking": True,'
contains "$NODE" 'model": "qwen3.8-27b-blackfrost-abliterated"'
contains "$NODE" 'temperature": 1.0'
contains "$NODE" 'top_p": 0.95'
contains "$NODE" 'top_k": 20'
contains "$NODE" 'NODE_CLASS_MAPPINGS = {"MuseGlimmerPrompt": MuseGlimmerPrompt}'
if grep -Eq '"sk-[[:alnum:]]{8,}' "$NODE"; then
  fail "$NODE contains a literal API-key-shaped value"
fi
"$NODE_TEST"

# The OSS Assets sidebar still reads volatile execution history. Restore a
# video-only view from immutable output files without copying or regenerating media.
contains "$MODULE" 'persistent_output_history'
contains "$PERSISTENT_HISTORY_NODE" 'discover_persistent_videos'
contains "$PERSISTENT_HISTORY_NODE" 'uuid.uuid5(HISTORY_NAMESPACE'
contains "$PERSISTENT_HISTORY_NODE" 'with prompt_queue.mutex:'
contains "$PERSISTENT_HISTORY_NODE" 'prompt_queue.history.update(merged)'
contains "$PERSISTENT_HISTORY_NODE" '"persistent_output_history": True'
contains "$PERSISTENT_HISTORY_NODE" '"video": [output]'
"$PERSISTENT_HISTORY_TEST"

# Krea artifacts are license-gated, revision-pinned, and checksum-verified.
contains "$DOWNLOAD" 'KREA2_ACCEPT_LICENSE'
contains "$DOWNLOAD" 'REV="e5ea8b4dd7f38f348b138eb0fe29f92c0e367e96"'
contains "$DOWNLOAD" 'krea2_raw_bf16.safetensors'
contains "$DOWNLOAD" 'f99bb0ff8e362b77342bc4994e0c50906fe7ef7074864b181b7d48d2fa6d03d7 26283332608'
contains "$DOWNLOAD" 'krea2_turbo_bf16.safetensors'
contains "$DOWNLOAD" 'krea2_turbo_int8_convrot.safetensors'
contains "$DOWNLOAD" 'qwen3vl_4b_bf16.safetensors'
contains "$DOWNLOAD" 'qwen3vl_4b_fp8_scaled.safetensors'
contains "$DOWNLOAD" 'krea2_style_reference.safetensors'
contains "$DOWNLOAD" 'krea2_identity_edit_v1_2.safetensors'
contains "$DOWNLOAD" 'krea_outfittransfer.safetensors'
contains "$DOWNLOAD" 'qwen3-vl-8b-heretic-1.3.0_fp8_e4m3fn.safetensors'
contains "$DOWNLOAD" '1fb1c78533a944ceb7a48c55b16b7a7290ed671ee666f8bd42e01c2da5ffbff5 17534334584'
contains "$DOWNLOAD" 'text_encoders/qwen3-vl-8b-heretic-1.3.0_bf16.safetensors'
contains "$DOWNLOAD" 'IDENTITY_REV="89e9e7a09ee2e5c9331e952063d79b1b8a703280"'
contains "$DOWNLOAD" 'OUTFIT_REV="827dab8588b6cb261cf9ae580c417bc068740b7f"'
contains "$DOWNLOAD" 'H3_PROMPT_REV="28dc0129b4c7c16304bc2ed3697c9437ae8ac2f3"'
contains "$DOWNLOAD" 'ABLITERATED_ENCODER_REPO="ahmed22xa/Huihui-Qwen3-VL-4B-Instruct-abliterated-comfy"'
contains "$DOWNLOAD" 'ABLITERATED_ENCODER_REV="6d6fc98f9bfa783dfa4f143804525742cb5dad62"'
contains "$DOWNLOAD" '03590b45adf6a071dd5de231d4e2b697355746e36ce2d9368b4c0587ba014cd2 8875719408'
contains "$DOWNLOAD" 'text_encoders/huihui_qwen3vl_4b_abliterated_bf16.safetensors'
contains "$DOWNLOAD" 'stage_verified_existing'
contains "$DOWNLOAD" 'missing_files'
contains "$DOWNLOAD" 'sha256sum "$file"'
contains "$DOWNLOAD" 'stat -c %s "$file"'
contains "$DOWNLOAD" 'mv -f "$destination.new" "$destination"'
contains "$DOWNLOAD" 'HF_TOKEN_PATH="$token_file"'
contains "$DOWNLOAD" 'Hugging Face token file must not be group/world-accessible'

# The video-backed Krea/FLUX profile is BF16, license-gated, immutable, and secret-safe.
contains "$KLEIN_DOWNLOAD" 'FLUX2_KLEIN_ACCEPT_NONCOMMERCIAL_LICENSE'
contains "$KLEIN_DOWNLOAD" 'KREA2_FLUX_LORA_ACCEPT_LICENSES'
contains "$KLEIN_DOWNLOAD" 'black-forest-labs/FLUX.2-klein-9B 92196c8e11f7b6cf2b7493e037d8c5345c559216'
contains "$KLEIN_DOWNLOAD" 'Comfy-Org/flux2-klein-9B 3f62d9d8ae1fec33c6e91453d5c712855b096b55'
contains "$KLEIN_DOWNLOAD" '0975d6b77b5f510b99547d6724a208e36527df654e8f6134f59ece3f9f30da58 18157185168'
contains "$KLEIN_DOWNLOAD" 'f0ff9239d56269ca1d05e5f86da6a79fac111af464955681f11c7ab0ec5ef6c1 16381517176'
contains "$KLEIN_DOWNLOAD" '233a8b1df4b3387f9f2bedaa2099d0e14cc946d1105f732de2a8600310b86f07 228588904'
contains "$KLEIN_DOWNLOAD" '40ce4ebd8af41f985ef7ff0b15c4989eacec155b9975c9649dbce00ba31fed46 228587744'
contains "$KLEIN_DOWNLOAD" 'CIVITAI_TOKEN_FILE'
contains "$KLEIN_DOWNLOAD" 'curl --config "$config"'
contains "$KLEIN_DOWNLOAD" 'mv -f "$destination.new" "$destination"'

# The video-backed Gokay realism lane is revision-pinned, BF16-native, and independent.
contains "$REALISM_DOWNLOAD" 'KREA2_ACCEPT_LICENSE'
contains "$REALISM_DOWNLOAD" 'gokaygokay/Krea-2-Realism-LoRA 32f0436ac10e985134364e7555898c9f121a46ce'
contains "$REALISM_DOWNLOAD" '6c38a7934c54a56e0f67753660a4500a094d6dce28a0ee4a0d1dc9f4975d32d2 469288512'
contains "$REALISM_DOWNLOAD" 'krea2_realism_lora.safetensors loras/krea2_realism_lora.safetensors'
contains "$REALISM_DOWNLOAD" 'krea2_turbo_bf16.safetensors'
contains "$REALISM_DOWNLOAD" 'KREA2_REALISM_LORA_READY'
contains "$MODULE" 'image_krea2_turbo_bf16_realism.json'
contains "$MODULE" 'krea2_realism_lora.safetensors'
contains "$MODULE" 'Pinned from `gokaygokay/Krea-2-Realism-LoRA@32f0436ac10e985134364e7555898c9f121a46ce`'
contains "$MODULE" '.widgets_values[7] = true'
contains "$MODULE" '.widgets_values[9] = 1'
contains "$MODULE" '.widgets_values[1] = false'

if grep -Eq 'hf download .*--token|curl .*token' "$KLEIN_DOWNLOAD"; then
  fail "$KLEIN_DOWNLOAD exposes a credential through process arguments"
fi

# The character-sheet workflow is a pure merge of immutable sources with exact defaults.
contains "$WORKFLOW_BUILDER" 'IDENTITY_REMOVE_NODES = {163, 223}'
contains "$WORKFLOW_BUILDER" 'krea2_turbo_bf16.safetensors'
contains "$WORKFLOW_BUILDER" 'qwen3vl_4b_bf16.safetensors'
contains "$WORKFLOW_BUILDER" 'krea2/krea2_identity_edit_v1_2.safetensors'
contains "$WORKFLOW_BUILDER" 'ultra_real_krea2_v2_bf16.safetensors", 0.6'
contains "$WORKFLOW_BUILDER" 'famegrid_standard_krea2_bf16.safetensors", 0.65'
contains "$WORKFLOW_BUILDER" 'flux-2-klein-9b-bf16.safetensors'
contains "$WORKFLOW_BUILDER" 'qwen_3_8b_bf16.safetensors'
contains "$WORKFLOW_BUILDER" 'QualityTier = Literal["turbo", "raw"]'
contains "$WORKFLOW_BUILDER" '"krea2_raw_bf16.safetensors"'
contains "$WORKFLOW_BUILDER" 'steps = 20 if quality_tier == "raw" else 10'
contains "$WORKFLOW_BUILDER" 'cfg = 3 if quality_tier == "raw" else 1'
contains "$WORKFLOW_BUILDER" 'sampler_name = "euler" if quality_tier == "raw" else "er_sde"'
contains "$WORKFLOW_BUILDER" 'removed_nodes.add(207)  # Krea2T enhancer is Turbo-specific.'
contains "$WORKFLOW_BUILDER" 'detail[141]["widgets_values"] = ["simple", steps, 1]'
contains "$WORKFLOW_BUILDER" 'detail[139]["widgets_values"] = [True, 530887432637999, "randomize", cfg]'
contains "$WORKFLOW_BUILDER" 'SINGLE_VIEW_PROMPT = ('
contains "$WORKFLOW_BUILDER" 'front view, three-quarter view, additional subjects, duplicate views, panels'
contains "$WORKFLOW_BUILDER" 'STYLE_PRESERVING_REFINEMENT_PROMPT = ('
contains "$WORKFLOW_BUILDER" 'Do not photorealize, stylize, redesign, beautify, duplicate'
contains "$WORKFLOW_BUILDER" 'identity_nodes[232]["widgets_values"][0] = 1'
contains "$WORKFLOW_BUILDER" 'slider_state["sliders"][0]["value"] = 1'
contains "$WORKFLOW_BUILDER" 'source_state = json.loads(identity_nodes[226]["properties"]["loadImagePixState"])'
contains "$WORKFLOW_BUILDER" '"ratio_preset": "1:1"'
contains "$WORKFLOW_BUILDER" '"ratio": "1:1", "w": 1024, "h": 1024'
contains "$WORKFLOW_BUILDER" 'identity_nodes[232], "target_latent", "LATENT"'
contains "$WORKFLOW_BUILDER" 'flux[46]["mode"] = 2'
contains "$WORKFLOW_BUILDER" 'flux[96]["mode"] = 2'
contains "$WORKFLOW_BUILDER" 'add_link(graph, 65, 0, 96, 0, "IMAGE")'
contains "$WORKFLOW_BUILDER" 'def rebuild_port_links(graph: Graph) -> None:'
contains "$WORKFLOW_BUILDER" 'def build_single_view_character_workflow('
contains "$WORKFLOW_BUILDER" 'def validate_single_view_character_graph('
contains "$WORKFLOW_BUILDER" 'def build_three_panel_character_sheet_workflow('
contains "$WORKFLOW_BUILDER" 'def validate_three_panel_character_sheet_graph('
contains "$WORKFLOW_BUILDER" 'THREE_PANEL_SHEET_PROMPT = ('
contains "$WORKFLOW_BUILDER" 'FULL-BODY REAR: complete direct back view turned 180'
contains "$WORKFLOW_BUILDER" 'MAGNIFIED FACE CLOSE-UP ONLY: a dramatically tighter and'
contains "$WORKFLOW_BUILDER" 'index[224]["widgets_values"][1] = 1024'
contains "$WORKFLOW_BUILDER" 'index[228]["widgets_values"][1] = 1024'
contains "$WORKFLOW_BUILDER" 'index[232]["widgets_values"][0] = 1'
contains "$WORKFLOW_BUILDER" 'VAE-encode approved identity reference'
contains "$WORKFLOW_BUILDER" 'The approved image must feed both trained identity channels'
contains "$WORKFLOW_BUILDER" '(226, 0, 233, 0)'
contains "$WORKFLOW_BUILDER" '(233, 0, 232, 1)'
contains "$WORKFLOW_BUILDER" '(226, 0, 232, 5)'
contains "$WORKFLOW_BUILDER" '(162, 0, 139, 5)'
contains "$WORKFLOW_BUILDER" 'the reference must provide tokens, never sampler initialization'
contains "$WORKFLOW_BUILDER" 'source.add_argument("--single-view", type=Path)'
contains "$WORKFLOW_BUILDER" 'source.add_argument("--three-panel", type=Path)'
contains "$WORKFLOW_BUILDER" 'def build_prompt_enhancer_refinement_workflow('
contains "$WORKFLOW_BUILDER" 'source.add_argument("--prompt-enhancer", type=Path)'
contains "$WORKFLOW_BUILDER" 'PROMPT_AUTHOR_ENCODER = "qwen3-vl-8b-heretic-1.3.0_bf16.safetensors"'
contains "$WORKFLOW_BUILDER" 'Prompt author only — BF16 Qwen3-VL-8B Heretic'
contains "$WORKFLOW_BUILDER" 'link[1:5] == [218, 0, 213, 0]'
contains "$WORKFLOW_BUILDER" '8B Heretic encoder must never feed Krea conditioning'
contains "$WORKFLOW_BUILDER" 'Do not add, remove, redesign, or beautify anything.'
contains "$WORKFLOW_BUILDER" 'link[1:5] == [164, 0, 56, 0]'
contains "$WORKFLOW_BUILDER" 'FLUX refinement output is not connected to its save node'
contains "$WORKFLOW_BUILDER" 'raise ValueError("duplicate node id")'
contains "$WORKFLOW_BUILDER" 'raise ValueError("duplicate link id")'
contains "$WORKFLOW_BUILDER" 'synchronize_pixaroma_lora_state(identity_nodes[231], IDENTITY_EDIT_LORA)'
contains "$WORKFLOW_BUILDER" 'validate_pixaroma_lora_state(index[231], IDENTITY_EDIT_LORA)'
contains "$PIXAROMA_STATE" 'def canonical_lora_name(raw_name: str) -> str:'
contains "$PIXAROMA_STATE" 'node["properties"]["loraLoaderState"] = json.dumps('
contains "$PIXAROMA_STATE" 'node["widgets_values"] = [copy.deepcopy(state)]'
contains "$PIXAROMA_STATE" 'def normalize_pixaroma_lora_graph(graph: Graph) -> Graph:'
"$PIXAROMA_STATE_TEST"

# The contest pack maps prompt skills onto audited local BF16 graphs without
# importing the untrusted skills or pretending unsupported cloud tools are local.
contains "$CONTEST_BUILDER" 'class IdentityVariant:'
contains "$CONTEST_BUILDER" 'def build_t2i_variant('
contains "$CONTEST_BUILDER" 'def build_identity_variant('
contains "$CONTEST_BUILDER" 'def build_sheet_variant('
contains "$CONTEST_BUILDER" 'def build_character_world_variant('
contains "$CONTEST_BUILDER" 'def build_outfit_transfer_variant('
contains "$CONTEST_BUILDER" 'krea2/krea_outfittransfer.safetensors'
contains "$CONTEST_BUILDER" 'def build_klein_finish_variant('
contains "$CONTEST_BUILDER" 'def build_h3_t2v_variant('
contains "$CONTEST_BUILDER" 'def build_h3_fl2va_variant('
contains "$CONTEST_BUILDER" 'def build_h3_ref_variant('
contains "$CONTEST_BUILDER" 'if len(workflows) != 21:'
contains "$CONTEST_BUILDER" 'pipeline["widgets_values"][1] = False'
contains "$CONTEST_BUILDER" 'pipeline["widgets_values"][7] = False'
contains "$CONTEST_BUILDER" 'index[232]["widgets_values"][0] = 1'
contains "$CONTEST_BUILDER" 'index[224]["widgets_values"][1] = 1024'
contains "$CONTEST_BUILDER" 'index[228]["widgets_values"][1] = 1024'
contains "$CONTEST_BUILDER" 'synchronize_pixaroma_lora_state(index[231], IDENTITY_EDIT_LORA)'
contains "$CONTEST_BUILDER" 'synchronize_pixaroma_lora_state(index[231], OUTFIT_TRANSFER_LORA)'
contains "$CONTEST_BUILDER" 'validate_pixaroma_lora_state(node)'
contains "$CONTEST_BUILDER" 'H3_FL2VA_LAST_PROMPT'
contains "$CONTEST_BUILDER" 'add_link(graph, 500, 0, 105, 1, "IMAGE")'
contains "$CONTEST_BUILDER" 'strip_model_metadata(graph)'
contains "$CONTEST_BUILDER" 'forbidden selectors or dependencies'
"$CONTEST_BUILDER_TEST"

[[ "$(grep -Ec '^[0-9a-f]{64} [0-9]+ (diffusion_models|text_encoders|vae|loras)/' "$DOWNLOAD")" -eq 16 ]] \
  || fail "Krea base manifest must contain exactly 16 pinned artifacts"
[[ "$(grep -Ec '^[0-9a-f]{64} [0-9]+ \$[A-Z0-9_]+_REPO \$[A-Z0-9_]+_REV ' "$DOWNLOAD")" -eq 5 ]] \
  || fail "Episode 24/30 auxiliary manifest must contain exactly 5 pinned artifacts"

# One deep phase controller serializes every GPU1 model family; the H3 command
# remains only as a compatibility adapter.
contains "$CREATIVE_PHASE" 'http://127.0.0.1:8188'
contains "$CREATIVE_PHASE" 'COMFYUI_URL must use loopback HTTP'
contains "$CREATIVE_PHASE" 'refusing model release while ComfyUI is busy'
contains "$CREATIVE_PHASE" '--data '\''{"unload_models":true,"free_memory":true}'\'''
contains "$CREATIVE_PHASE" 'krea | h3-fl2va | h3-ref2va | music3 | upscale'
contains "$CREATIVE_PHASE" 'CREATIVE_MODEL_PHASE_READY family=%s; queue only the matching workflow'
contains "$CREATIVE_PHASE" 'CREATIVE_MODEL_PHASE_RELEASED family=none'
contains "$H3_PHASE" 'CREATIVE_MODEL_PHASE_BIN'
absent "$CREATIVE_PHASE" '/interrupt'
"$CREATIVE_PHASE_TEST"
"$UPSCALER_TEST"

# MiniMax H3 is separately authorized, revision-pinned, complete, and atomic.
contains "$H3_DOWNLOAD" 'MINIMAX_H3_ACCEPT_LICENSE'
contains "$H3_DOWNLOAD" 'MINIMAX_H3_AUTHORIZED'
contains "$H3_DOWNLOAD" 'REV="dc559027db79c174125df4d827db55cd11178860"'
contains "$H3_DOWNLOAD" 'minimax_h3_fl2va_bf16.safetensors'
contains "$H3_DOWNLOAD" 'minimax_h3_ref2va_bf16.safetensors'
contains "$H3_DOWNLOAD" 'qwen3vl_32b_minimax_h3_bf16.safetensors'
contains "$H3_DOWNLOAD" "python3 -c 'import hf_xet'"
contains "$H3_DOWNLOAD" 'unset HF_HUB_DISABLE_XET'
contains "$H3_DOWNLOAD" 'sha256sum "$file"'
contains "$H3_DOWNLOAD" 'mv -f "$destination.new" "$destination"'
[[ "$(grep -Fc 'rm -rf "$STAGING"' "$H3_DOWNLOAD")" -eq 1 ]] \
  || fail "MiniMax H3 staging may be removed only after successful installation"
[[ "$(grep -Ec '^[0-9a-f]{64} [0-9]+ (diffusion_models|text_encoders|vae|loras)/' "$H3_DOWNLOAD")" -eq 8 ]] \
  || fail "MiniMax H3 BF16 manifest must contain exactly 8 pinned artifacts"

# MiniMax Music 3 is license-gated, revision-pinned, full quality, and atomic.
contains "$MUSIC3_DOWNLOAD" 'MINIMAX_MUSIC3_ACCEPT_LICENSE'
contains "$MUSIC3_DOWNLOAD" 'REV="6baad88896848433857c170ba4f05d2ea9d5f218"'
contains "$MUSIC3_DOWNLOAD" 'minimax_music3_dit_fp16.safetensors'
contains "$MUSIC3_DOWNLOAD" 'minimax_music3_text_encoder_bf16.safetensors'
contains "$MUSIC3_DOWNLOAD" 'minimax_music3_dav.safetensors'
contains "$MUSIC3_DOWNLOAD" 'MiniMax-Music3 Community License'
contains "$MUSIC3_DOWNLOAD" "python3 -c 'import hf_xet'"
contains "$MUSIC3_DOWNLOAD" 'sha256sum "$file"'
contains "$MUSIC3_DOWNLOAD" 'mv -f "$destination.new" "$destination"'
[[ "$(grep -Fc 'rm -rf "$STAGING"' "$MUSIC3_DOWNLOAD")" -eq 1 ]] \
  || fail "MiniMax Music 3 staging may be removed only after successful installation"
[[ "$(grep -Ec '^[0-9a-f]{64} [0-9]+ (diffusion_models|text_encoders|vae)/' "$MUSIC3_DOWNLOAD")" -eq 3 ]] \
  || fail "MiniMax Music 3 manifest must contain exactly 3 pinned artifacts"

# Activation is explicit and rollback-aware; Comfy stays on GPU1, Muse on GPU0.
contains "$ACTIVATE" 'prior_running=()'
contains "$ACTIVATE" 'inference_container_running "$container"'
contains "$ACTIVATE" 'comfy_was_active=0'
contains "$ACTIVATE" 'trap rollback ERR INT TERM'
contains "$ACTIVATE" 'sudo systemctl stop comfyui.service'
contains "$ACTIVATE" 'if [ "$comfy_was_active" -eq 1 ]; then'
contains "$ACTIVATE" 'CUDA_VISIBLE_DEVICES=1'
contains "$ACTIVATE" 'GPU_DEVICE=0 PORT="$AUTHOR_PORT" bash "$AUTHOR_LAUNCHER"'
contains "$ACTIVATE" 'lacks the pinned revision marker'
contains "$ACTIVATE" 'ssh -N -L 8188:127.0.0.1:8188 desktop'

# The runbook distinguishes globally available API use from blocked EU weights.
contains "$RUNBOOK" 'MINIMAX_H3_AUTHORIZED=yes'
contains "$RUNBOOK" 'MINIMAX_MUSIC3_ACCEPT_LICENSE=yes'
contains "$RUNBOOK" 'ComfyUI 0.34.0'
contains "$RUNBOOK" 'workflow templates 0.11.66'
contains "$RUNBOOK" 'comfyui-qwen21'
contains "$RUNBOOK" 'minimax_music3_dit_fp16.safetensors'
contains "$RUNBOOK" 'minimax_music3_text_encoder_bf16.safetensors'
contains "$RUNBOOK" 'minimax_music3_dav.safetensors'
contains "$RUNBOOK" 'minimax-music3-full-quality'
contains "$RUNBOOK" 'creative-model-phase prepare music3'
contains "$RUNBOOK" 'creative-model-phase prepare h3-fl2va'
contains "$RUNBOOK" 'creative-model-phase prepare h3-ref2va'
contains "$RUNBOOK" 'creative-model-phase prepare upscale'
contains "$RUNBOOK" 'SeedVR2 7B FP16 natural'
contains "$RUNBOOK" 'native masters remain authoritative'
contains "$RUNBOOK" 'local H3 REF2VA singing/audio-sync workflow'
contains "$RUNBOOK" 'Disk inventory is not simultaneous VRAM residency'
contains "$RUNBOOK" 'minimax_h3_fl2va_bf16.safetensors'
contains "$RUNBOOK" 'minimax_h3_ref2va_bf16.safetensors'
contains "$RUNBOOK" '61.73 GiB'
contains "$RUNBOOK" 'You do not manually unload the encoder, DiT, and VAEs between nodes'
contains "$RUNBOOK" 'Do not queue Krea and H3 simultaneously on GPU1'
contains "$RUNBOOK" '--data '\''{"unload_models":true,"free_memory":true}'\'''
contains "$RUNBOOK" 'video_minimax_h3_bf16_t2v'
contains "$RUNBOOK" 'video_minimax_h3_bf16_i2v'
contains "$RUNBOOK" 'video_minimax_h3_bf16_r2v'
contains "$RUNBOOK" 'qwen3vl_32b_minimax_h3_bf16.safetensors'
contains "$RUNBOOK" 'Candidate topology; must pass the qualification above'
contains "$RUNBOOK" 'Make a character-driven short film, one scene at a time'
contains "$RUNBOOK" 'Definition present:'
contains "$RUNBOOK" 'Krea 2 + Edit Lora - Character and Background'
contains "$RUNBOOK" '687b83789e9da4fddb71347514e2f255a57e598bfdf5feaf4f956152306af274'
contains "$RUNBOOK" 'pixaroma-ep24-krea2-bf16'
contains "$RUNBOOK" 'eight workflows demonstrated by the video'
contains "$RUNBOOK" 'LoraLoaderModelOnly'
contains "$RUNBOOK" 'three later experimental topologies'
contains "$RUNBOOK" 'huihui_qwen3vl_4b_abliterated_bf16.safetensors'
contains "$RUNBOOK" '8,875,719,408 bytes'
contains "$RUNBOOK" '**147 user workflows:**'
contains "$RUNBOOK" 'four tested H3-output finishing'
contains "$RUNBOOK" 'Real-ESRGAN x4plus→2×'
contains "$RUNBOOK" 'Lanczos is the no-invention fidelity'
contains "$RUNBOOK" 'krea2-max-quality-bf16'
contains "$RUNBOOK" 'contest-production-bf16'
contains "$RUNBOOK" '21 purpose-built contest workflows'
contains "$RUNBOOK" 'Picture 1 = character'
contains "$RUNBOOK" 'Picture 1 = opening'
contains "$RUNBOOK" 'prompt expansion and style LoRA disabled'
contains "$RUNBOOK" 'SeedVR2 INT8 video utility is not silently promoted'
contains "$RUNBOOK" 'eligibility, submission dates, duration, licensing, disclosure'
contains "$RUNBOOK" 'krea2_raw_bf16.safetensors'
contains "$RUNBOOK" '52 steps and CFG 3.5'
contains "$RUNBOOK" '3d. Krea 2 Text to Image + Prompt Enhancer + FLUX.2 Klein Realism - Abliterated BF16'
contains "$RUNBOOK" 'full-BF16 Qwen3-VL-8B Heretic feeds only `TextGenerate`'
contains "$RUNBOOK" 'Krea requires twelve 2560-wide hidden-layer outputs'
contains "$RUNBOOK" 'krea2-flux2-klein9b-bf16'
contains "$RUNBOOK" 'krea2-character-sheet-bf16'
contains "$RUNBOOK" 'Krea 2 Single-View Character + Optional Realism and FLUX.2 Klein 9B BF16'
contains "$RUNBOOK" 'Krea 2 Three-Panel Character Sheet BF16'
contains "$RUNBOOK" 'one native RAW Krea pass'
contains "$RUNBOOK" 'both realism LoRAs bypassed'
contains "$RUNBOOK" '`ref_boost=1`'
contains "$RUNBOOK" 'source-panel outpainting'
contains "$RUNBOOK" 'minimax-h3-production-bf16'
contains "$RUNBOOK" 'creative-model-phase prepare h3-fl2va'
contains "$RUNBOOK" 'creative-model-phase prepare h3-ref2va'
contains "$RUNBOOK" 'There is intentionally no in-graph unload node'
contains "$RUNBOOK" 'character-bible.md'
contains "$RUNBOOK" 'desktop-vllm/qwen3.8-27b-blackfrost-abliterated'
contains "$RUNBOOK" 'compile and render exactly one scene'
contains "$RUNBOOK" 'Do not queue the next scene until this scene is accepted'
contains "$RUNBOOK" 'ffmpeg -f concat -safe 0 -i concat.txt -c copy final.mp4'
contains "$RUNBOOK" 'MiniMax H3 API is'
contains "$RUNBOOK" 'Krea2ImageNode'
contains "$RUNBOOK" 'Krea2StyleReferenceNode'
contains "$RUNBOOK" 'MinimaxHailuo03ContextIRNode'
contains "$RUNBOOK" 'MinimaxHailuo03RegenerateNode'
contains "$RUNBOOK" 'MiniMaxH3ReferenceToVideo'
contains "$RUNBOOK" 'Blackfrost Qwen Creative Prompt'
contains "$RUNBOOK" '54 curated workflows'
contains "$RUNBOOK" 'image_krea2_turbo_t2i'
contains "$RUNBOOK" 'image_krea2_turbo_bf16_realism'
contains "$RUNBOOK" 'image_krea2_turbo_bf16_image_style_reference'
contains "$RUNBOOK" 'gokaygokay/Krea-2-Realism-LoRA@32f0436ac10e985134364e7555898c9f121a46ce'
contains "$RUNBOOK" 'Never stack Gokay, FameGrid, and UltraReal in one run.'
contains "$RUNBOOK" 'no curated or Episode 30 workflow selects them'
contains "$RUNBOOK" 'Do not open the similarly named'
contains "$RUNBOOK" 'lower-precision selectors'
contains "$RUNBOOK" 'sharing a text encoder or VAE does not make a different DiT compatible'
contains "$RUNBOOK" 'Blackfrost-AI/Qwen3.8-27B-ABLITERATED-BF16'
contains "$RUNBOOK" '9d85770e5eb602322b4bceef55beda357e0bd0ca'
contains "$RUNBOOK" 'the upstream safety-stock checkpoint'
contains "$RUNBOOK" '55,586,061,398 bytes'
contains "$RUNBOOK" 'ComfyUI-Manager'
contains "$RUNBOOK" 'manual human review'
contains "$H3_RUNBOOK" 'comfyui-krea2-minimax-h3-muse-runbook.md'
contains "$ASSETS_RUNBOOK" '`--enable-assets`'
contains "$ASSETS_RUNBOOK" '/api/assets/seed?wait=true'
contains "$ASSETS_RUNBOOK" "'{\"roots\":[\"output\"]}'"
contains "$ASSETS_RUNBOOK" '/var/lib/comfyui/output'
contains "$ASSETS_RUNBOOK" '/var/lib/comfyui/user/comfyui.db'
contains "$ASSETS_RUNBOOK" '`persistent_output_history` startup extension'
contains "$ASSETS_RUNBOOK" '**Assets → Generated**'
contains "$ASSETS_RUNBOOK" '.persistent_output_history == true'

"$TRANSITION_TEST"
"$DOWNLOAD_TEST"

printf 'PASS: Nix-managed ComfyUI + Krea 2 + MiniMax H3 + MiniMax Music 3 + Muse contract is internally consistent\n'
