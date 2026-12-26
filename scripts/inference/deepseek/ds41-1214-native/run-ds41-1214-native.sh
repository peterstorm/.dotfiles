#!/usr/bin/env bash
# DeepSeek-V4.1-Flash-1214 on ds4-native (peterstorm/ds4-native), served from its own released
# Checkpoint: the MXFP4 Experts streamed from the NVMe into a VRAM Expert cache on the two RTX PRO
# 6000s, behind Project Maya's OpenAI-compatible server, as deepseek-v4.1-flash-1214-native on :8000
# with the shared inference key (262,144-token context, the executor's). Once a launch serves, the
# container restarts with Docker at boot until it is stopped.
#
# It serves two primaries, by WEIGHTS, each in its own container: `deepseek-1214` (WEIGHTS=deepseek,
# the default, since 2026-12-15) and `warmind` (WEIGHTS=warmind, jcartu's WARMIND-1214, since
# 2026-12-17). switch-primary.sh runs --launch here with the primary's WEIGHTS (after its idle gate,
# stopping the previous primary and waiting for free GPUs), and switching to another primary runs
# --stop with the same WEIGHTS. switch-primary.sh knows the primary by the container's name.
#
#   WEIGHTS   deepseek   DeepSeek's release: NATIVE/backbone.safetensors, container ds41-1214-native,
#                        served as deepseek-v4.1-flash-1214-native
#             warmind    WARMIND-1214 (pins.sh): DeepSeek's Checkpoint, store, layout file and Engram
#                        copy with WARMIND's Backbone (build-ds41-1214-native.sh warmind), container
#                        ds41-1214-warmind-native, served as warmind-1214-native
#
# It is the 1017 profile (deepseek/ds41-1017-native/run-ds41-1017-native.sh) on another model: the
# same Maya server and patch, the same engine settings, measured there. What differs:
#   - the engine (DS41_1214_DS4N_COMMIT, pins.sh) reads the Checkpoint itself: --checkpoint-dir (the
#     verified download, cut down to what serving reads) and --engram-layout take the place of 1017's
#     GGUF, and the engine refuses an Expert store and a layout file that name different Checkpoints;
#   - everything served is built from 1214's Checkpoint by build-ds41-1214-native.sh (the Expert
#     store, the Backbone, the Engram layout file and copy); nothing is shared with 1017's files;
#   - WARMIND is 1214's own derivative (WARMIND-1214), not 1017's, and gets its own container;
#   - the Expert profile (--prior, which Experts the caches start with) is 1017's: it changes speed
#     only, never an output, until 1214 has one of its own;
#   - no Store replica by default: the second NVMe holds 1017's replica, and 1214's Checkpoint and
#     Engram copy. STORE_REPLICAS names one when there is.
#
# What the repository owns: the image by name, the engine by commit, Maya by commit and patch, the
# Checkpoint by REPO@REV and manifest (pins.sh), the settings, and the workstation gates (two idle
# RTX PRO 6000s, comfyui stopped, port 8000 free).
#
# Modes:
#   --preflight   check every pin and built file, and that ComfyUI is off, without touching the GPUs
#   --install     build the pinned engine and its tools, the tokenizer and the server (once per
#                 commit; GPUs not needed); build-ds41-1214-native.sh uses the tools
#   --launch      start the server container (default); returns once it serves, set to restart at boot
#   --stop        stop it (and so keep it down at boot)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/shared/inference-api-key.sh
source "$SCRIPT_DIR/../../shared/inference-api-key.sh"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$SCRIPT_DIR/../../shared/inference-profile-catalog.sh"
# shellcheck source=scripts/inference/shared/inference-store-replicas.sh
source "$SCRIPT_DIR/../../shared/inference-store-replicas.sh"
# shellcheck source=scripts/inference/shared/inference-gpu-session.sh
source "$SCRIPT_DIR/../../shared/inference-gpu-session.sh"
# shellcheck source=scripts/inference/shared/comfyui-gpu.sh
source "$SCRIPT_DIR/../../shared/comfyui-gpu.sh"
# shellcheck source=scripts/inference/deepseek/ds41-1214-native/pins.sh
source "$SCRIPT_DIR/pins.sh"

IMAGE="ds4-native-dev:2"
DS4N_COMMIT="$DS41_1214_DS4N_COMMIT"
C12="${DS4N_COMMIT:0:12}"
DS4N_SRC="${DS4N_SRC:-$HOME/dev/ds4-native}"
CHECKPOINT="$DS41_1214_REPO@$DS41_1214_REVISION"
# MODELS_DIR, NATIVE, HF and NVME2 are the desktop's; tests/ds41-1214-native-contract.sh points them
# at a temp dir.
MODELS_DIR="${MODELS_DIR:-/models/ds41}"
NATIVE="${NATIVE:-$DS41_1214_NATIVE}"
HF="${HF:-$DS41_1214_DEFAULT_HF}"
NVME2="${NVME2:-/models/nvme2}"
# The second NVMe's directory for 1214: the Checkpoint and the Engram copy, mounted read-only.
CHECKPOINT_ROOT="$(dirname "$HF")"
# Maya: the 1017 profile's commit, patch and installed copy (one copy serves both profiles).
MAYA_COMMIT="b3fa99ec244e7885ec04ef456eac0d52474dba95"
MAYA_DIR="$MODELS_DIR/project-maya"
MAYA_PATCH="$SCRIPT_DIR/../ds41-1017-native/maya-serve.patch"
MAYA_SERVE="$MODELS_DIR/native/maya-${MAYA_COMMIT:0:12}-$(sha256sum "$MAYA_PATCH" | cut -c1-12)"
SERVE_DIR="$NATIVE/serve"
ENGINE="$NATIVE/bin/ds4n-serve-$C12"
ENGRAM_TOOL="$NATIVE/bin/ds4n-engram-copy-$C12"
TOKENIZER="$SERVE_DIR/tokenizer"
CONFIG="$SERVE_DIR/ds4-native.json"
STORE="$NATIVE/experts.ds4n"
LAYOUT="$NATIVE/engram-layout.safetensors"
# Which Backbone serves (above): its file, the source its header and build mark must name, the build
# step that made it, the container and the served id. Everything else is DeepSeek's for both.
WEIGHTS="${WEIGHTS:-deepseek}"
case "$WEIGHTS" in
  deepseek)
    BACKBONE="$NATIVE/backbone.safetensors"
    BACKBONE_SOURCE="$CHECKPOINT"
    BACKBONE_STEP=backbone
    NAME="ds41-1214-native"
    SERVED_MODEL="deepseek-v4.1-flash-1214-native"
    ;;
  warmind)
    BACKBONE="$NATIVE/warmind/backbone.safetensors"
    BACKBONE_SOURCE="$DS41_1214_WARMIND_SOURCE"
    BACKBONE_STEP=warmind
    NAME="ds41-1214-warmind-native"
    SERVED_MODEL="warmind-1214-native"
    ;;
  *) echo "error: WEIGHTS is deepseek or warmind: $WEIGHTS" >&2; exit 2 ;;
esac
STORE_REPLICAS="${STORE_REPLICAS:-}"
REPLICA_DEPTH="${REPLICA_DEPTH:-}"
# The Engram copy (build-ds41-1214-native.sh, step engram); ENGRAM= reads the rows from the
# Checkpoint's shards 47-48 instead (serving.md, Engram copy: a fresh 60K prompt ~70 % slower).
ENGRAM="${ENGRAM-$DS41_1214_ENGRAM}"
[[ -z "$ENGRAM" || ("$ENGRAM" == /* && "$ENGRAM" != *:*) ]] || { echo "error: ENGRAM is an absolute path without colons: $ENGRAM" >&2; exit 2; }
# The DSpark head: the Checkpoint's mtp.* shards 44-46. Drafts are verified: speed only.
DSPARK="$HF"
PROFILE="$MODELS_DIR/baseline/maya-expert-profile.bin"
# The settings below are the 1017 profile's, measured there (its comments): 1214 has the same
# shapes, so the same VRAM, RAM and timings.
LANES="${LANES:-4}"
[[ "$LANES" =~ ^[1-8]$ ]] || { echo "error: LANES is 1 to 8: $LANES" >&2; exit 2; }
SWEEP_SLOTS="${SWEEP_SLOTS:-384}"
# The default is measured on the headless boot; the launch lowers it when a desktop session holds
# VRAM (workstation gates, below). An explicit SLOTS is taken as given.
SLOTS_GIVEN="${SLOTS:+yes}"
SLOTS="${SLOTS:-$((8528 - 78 * (LANES - 1)))}"
RAM_RECORDS="${RAM_RECORDS:-3400}"
RAM_POLICY="${RAM_POLICY:-victim}"
[[ "$RAM_POLICY" =~ ^(popular|recent|victim)$ ]] || { echo "error: RAM_POLICY is popular, recent or victim: $RAM_POLICY" >&2; exit 2; }
SWEEP_MIN="${SWEEP_MIN:-96}"
CHECKPOINT_GB="${CHECKPOINT_GB:-6}"
REWIND_POINTS="${REWIND_POINTS:-8}"
NATIVE_EXTRA_ENV="${NATIVE_EXTRA_ENV:-}"
PORT=8000
CONTAINER_HOME="$MODELS_DIR/.home"
MODE="${1:---launch}"

case "$MODE" in
  --preflight | --install | --launch | --stop) ;;
  *) echo "usage: ${0##*/} [--preflight|--install|--launch|--stop]" >&2; exit 2 ;;
esac

die() { echo "error: $*" >&2; exit 1; }

if [ "$MODE" = --stop ]; then
  inference_stop_container_if_present "$NAME"
  echo "stopped $NAME"
  exit 0
fi

# --- pins: image, sources, Checkpoint --------------------------------------------------------------
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE is absent (ds4-native: scripts/dev.sh image)"
mountpoint -q "$MODELS_DIR" || die "$MODELS_DIR is not mounted (rpool/models/ds41)"
mountpoint -q "$NVME2" || die "$NVME2 is not mounted: it holds $CHECKPOINT's Checkpoint"
git -C "$MAYA_DIR" cat-file -e "$MAYA_COMMIT^{commit}" 2>/dev/null || die "Maya checkout at $MAYA_DIR has no commit $MAYA_COMMIT"
[ -f "$MAYA_DIR/.venv/pyvenv.cfg" ] || die "Maya's .venv is missing ($MAYA_DIR/.venv; its python is the image's)"

container_run=(--user "$(id -u):$(id -g)" -e HOME="$CONTAINER_HOME" -e PYTHONDONTWRITEBYTECODE=1 -v "$MODELS_DIR:$MODELS_DIR")
mkdir -p "$CONTAINER_HOME" "$NATIVE/bin" "$SERVE_DIR"

# --install reads only the tokenizer from the Checkpoint, so it can run before the download is
# verified, once tokenizer.json is there.
if [ "$MODE" = --install ]; then
  [ -f "$HF/tokenizer.json" ] || die "missing $HF/tokenizer.json (download-ds41-1214.sh)"
  git -C "$DS4N_SRC" fetch -q origin
  git -C "$DS4N_SRC" cat-file -e "$DS4N_COMMIT^{commit}" 2>/dev/null || die "$DS4N_SRC has no commit $DS4N_COMMIT"
  scratch="$(mktemp -d "$NATIVE/.build-$C12.XXXXXX")"
  trap 'rm -rf "$scratch"' EXIT
  git -C "$DS4N_SRC" archive "$DS4N_COMMIT" | tar -x -C "$scratch"
  # seccomp lifted: ds4n_io_tests open real files through io_uring, which Docker's default profile
  # blocks (io_uring_queue_init fails, and 10 of the 17 I/O cases with it).
  docker run --rm "${container_run[@]}" --security-opt seccomp=unconfined -v "$scratch:/src" -w /src "$IMAGE" bash -c \
    "cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_CUDA_COMPILER=/usr/local/cuda/bin/nvcc >/dev/null \
     && cmake --build build --target ds4n-serve ds4n-store-build ds4n-engram-copy ds4n_tests ds4n_io_tests \
     && build/ds4n_tests >/dev/null && build/ds4n_io_tests >/dev/null"
  for t in ds4n-serve ds4n-store-build ds4n-engram-copy; do install -m 755 "$scratch/build/$t" "$NATIVE/bin/$t-$C12"; done
  # The pinned commit's own tools for the build: the layout file's runner and the Backbone fetcher.
  rm -rf "$NATIVE/tools-$C12.tmp" && mkdir -p "$NATIVE/tools-$C12.tmp"
  cp -r "$scratch/tools/engram-layout" "$scratch/tools/hf-backbone" "$NATIVE/tools-$C12.tmp/"
  rm -rf "$NATIVE/tools-$C12" && mv "$NATIVE/tools-$C12.tmp" "$NATIVE/tools-$C12"
  echo "$DS4N_COMMIT" >"$ENGINE.commit"
  # The tokenizer in Maya's form, from the Checkpoint's tokenizer.json (Maya's own exporter).
  docker run --rm "${container_run[@]}" -v "$CHECKPOINT_ROOT:$CHECKPOINT_ROOT:ro" -w "$MAYA_DIR/tools/ds4" "$IMAGE" \
    "$MAYA_DIR/.venv/bin/python" -c "import pathlib, pack; pack.write_tokenizer(pathlib.Path('$TOKENIZER'), pathlib.Path('$HF'))"
  # The server: the pinned commit's tree with the 1017 profile's patch, its tests run (no GPU).
  if [ ! -f "$MAYA_SERVE/.installed" ]; then
    rm -rf "$MAYA_SERVE.tmp" && mkdir -p "$MAYA_SERVE.tmp"
    git -C "$MAYA_DIR" archive "$MAYA_COMMIT" | tar -x -C "$MAYA_SERVE.tmp"
    patch -d "$MAYA_SERVE.tmp" -p1 --batch --forward --quiet <"$MAYA_PATCH"
    docker run --rm "${container_run[@]}" -w "$MAYA_SERVE.tmp" "$IMAGE" "$MAYA_DIR/.venv/bin/python" -m unittest -q \
      serve.test_keepalive serve.test_server serve.test_tools serve.test_stop serve.test_ds41_conformance serve.test_fair
    echo "$MAYA_COMMIT $(sha256sum "$MAYA_PATCH" | cut -d' ' -f1)" >"$MAYA_SERVE.tmp/.installed"
    rm -rf "$MAYA_SERVE" && mv "$MAYA_SERVE.tmp" "$MAYA_SERVE"
  fi
  echo "installed $ENGINE, its store and Engram copy tools, $NATIVE/tools-$C12, $TOKENIZER and $MAYA_SERVE"
  exit 0
fi

# --- the Checkpoint, and what the build made -------------------------------------------------------
[ "$(cat "$HF/.download-complete" 2>/dev/null)" = "$CHECKPOINT" ] || die "$HF holds no verified $CHECKPOINT (download-ds41-1214.sh --verify)"
for f in "$HF/config.json" "$HF/model.safetensors.index.json" "$HF/tokenizer.json" "$PROFILE" \
  "$HF"/model-0004{4,5,6,7,8}-of-00048.safetensors; do
  [ -f "$f" ] || die "missing $f"
done
[ -x "$ENGINE" ] && [ "$(cat "$ENGINE.commit" 2>/dev/null)" = "$DS4N_COMMIT" ] || die "engine $ENGINE is not installed: ${0##*/} --install"
[ -f "$TOKENIZER/vocab.json" ] && [ -f "$TOKENIZER/chat_template.jinja" ] || die "tokenizer $TOKENIZER is missing: ${0##*/} --install"
[ -f "$MAYA_SERVE/.installed" ] || die "the patched server $MAYA_SERVE is not installed: ${0##*/} --install"
# Each built file, marked by the build with the source it was made and checked for.
for step in layout store; do
  [ "$(cat "$NATIVE/.built-$step" 2>/dev/null)" = "$CHECKPOINT" ] || die "$step is not built for $CHECKPOINT: build-ds41-1214-native.sh $step"
done
[ "$(cat "$NATIVE/.built-$BACKBONE_STEP" 2>/dev/null)" = "$BACKBONE_SOURCE" ] ||
  die "$BACKBONE_STEP is not built for $BACKBONE_SOURCE: build-ds41-1214-native.sh $BACKBONE_STEP"
for f in "$BACKBONE" "$STORE" "$LAYOUT"; do [ -f "$f" ] || die "missing $f"; done

# The source hf-backbone recorded in the Backbone's safetensors header (__metadata__.source).
backbone_source() {
  local header
  header="$(head -c 8 "$1" | od -An -tu8 | tr -d ' ')"
  dd if="$1" iflag=skip_bytes,count_bytes skip=8 count="$header" status=none | jq -r '.__metadata__.source // empty'
}
[ "$(backbone_source "$BACKBONE")" = "$BACKBONE_SOURCE" ] || die "$BACKBONE is not $BACKBONE_SOURCE's Backbone (WEIGHTS=$WEIGHTS)"

# Store replicas (shared/inference-store-replicas.sh): none unless STORE_REPLICAS names them.
inference_store_replicas "$STORE" "$STORE_REPLICAS" "$MODELS_DIR" || exit 1
if ((${#INFERENCE_STORE_REPLICAS[@]} == 0)); then
  [ -z "$REPLICA_DEPTH" ] || die "REPLICA_DEPTH=$REPLICA_DEPTH without STORE_REPLICAS: STORE alone takes a step's reads all at once"
else
  [[ -z "$REPLICA_DEPTH" || "$REPLICA_DEPTH" =~ ^[1-9][0-9]*$ ]] || die "REPLICA_DEPTH is a positive count: $REPLICA_DEPTH"
fi

# The Engram copy: resolved, so the container opens the file checked here; a file in the
# Checkpoint's directory (the default) or under MODELS_DIR needs no mount of its own.
engram="" engram_read=()
if [ -n "$ENGRAM" ]; then
  engram="$(realpath -e "$ENGRAM" 2>/dev/null)" || die "missing $ENGRAM (ENGRAM): build-ds41-1214-native.sh engram"
  [[ "$engram" != *:* ]] || die "ENGRAM: $ENGRAM resolves to $engram, a path with a colon"
  [ -f "$engram" ] || die "ENGRAM: $engram is not a file"
  id="$(stat -L -c %d:%i "$engram")"
  for f in "$STORE" "${INFERENCE_STORE_REPLICAS[@]}"; do
    [ "$id" != "$(stat -L -c %d:%i "$f")" ] || die "ENGRAM: $ENGRAM is the file $f is"
  done
  case "$engram" in
    "$CHECKPOINT_ROOT"/* | "$MODELS_DIR"/*) ;;
    *) engram_read=(-v "$(dirname "$engram"):$(dirname "$engram"):ro") ;;
  esac
fi
checkpoint_read=(-v "$CHECKPOINT_ROOT:$CHECKPOINT_ROOT:ro")

# An engine from before the Checkpoint path would take --checkpoint-dir for an unknown flag.
grep -aqF -- '--checkpoint-dir DIR --engram-layout FILE' "$ENGINE" || die "engine $C12 does not serve from a Checkpoint"
((${#INFERENCE_STORE_REPLICAS[@]} == 0)) || inference_engine_reads_replicas "$ENGINE" ||
  die "engine $C12 predates Store replicas: set STORE_REPLICAS="

# In both modes: switch-primary.sh preflights before it stops what serves.
inference_require_comfyui_off 0,1 || exit 1

if [ "$MODE" = --preflight ]; then
  if [ -n "$engram" ]; then
    [ -x "$ENGRAM_TOOL" ] || die "the Engram copy tool $ENGRAM_TOOL is not installed: ${0##*/} --install"
    docker run --rm "${container_run[@]}" --security-opt seccomp=unconfined "${checkpoint_read[@]}" "${engram_read[@]}" \
      "${INFERENCE_REPLICA_MOUNTS[@]}" "$IMAGE" "$ENGRAM_TOOL" --check "$engram" "$HF" >/dev/null ||
      die "the Engram copy $engram does not check against $HF: build-ds41-1214-native.sh engram"
  fi
  echo "DS4.1-1214 ds4-native preflight: PASS (image $IMAGE, engine $C12, Maya ${MAYA_SERVE##*/}, $CHECKPOINT, $WEIGHTS Backbone $BACKBONE_SOURCE, container $NAME, store $INFERENCE_STORES, Engram rows ${engram:-from the Checkpoint})"
  exit 0
fi

# --- workstation gates ------------------------------------------------------------------------
mapfile -t gpu_rows < <(nvidia-smi --query-gpu=index,name,memory.used --format=csv,noheader,nounits)
[ "${#gpu_rows[@]}" -eq 2 ] || die "this profile requires exactly two GPUs; found ${#gpu_rows[@]}"
for row in "${gpu_rows[@]}"; do
  IFS=, read -r index name memory_used <<<"$row"
  [[ "$name" == *"RTX PRO 6000 Blackwell"* ]] || die "GPU ${index// /} is not an RTX PRO 6000 Blackwell: $name"
  ((${memory_used// /} <= 1024)) || die "GPU ${index// /} has ${memory_used// /} MiB in use; stop every GPU workload"
done
# A graphical session keeps up to the gate's 1 GiB on a GPU, which the headless default has no
# room for (shared/inference-gpu-session.sh: measured 2026-12-15 on this profile).
if [ -z "$SLOTS_GIVEN" ]; then
  desktop_mib="$(inference_gpu_session_mib)" || die "nvidia-smi gave no memory reading"
  SLOTS="$(inference_session_slots "$SLOTS" "$desktop_mib")"
  if ((desktop_mib > 256)); then
    echo "a desktop session holds ${desktop_mib} MiB of a GPU: ${SLOTS} Slots (set SLOTS to override)"
  fi
fi
inference_remove_container_if_present "$NAME"
if ss -H -ltn | awk '{print $4}' | grep -Eq '(^|:)8000$'; then
  die "host port 8000 is already listening; stop the active profile first"
fi

# --- the server's config (rewritten each launch from the values above) ------------------------
jq -n --arg exe "$ENGINE" --arg backbone "$BACKBONE" --arg store "$INFERENCE_STORES" --arg depth "$REPLICA_DEPTH" \
  --arg checkpoint "$HF" --arg layout "$LAYOUT" --arg dspark "$DSPARK" \
  --arg profile "$PROFILE" --arg slots "$SLOTS" --arg ram "$RAM_RECORDS" --arg ram_policy "$RAM_POLICY" --arg sweep "$SWEEP_MIN" \
  --arg ckpt "$CHECKPOINT_GB" --arg points "$REWIND_POINTS" --arg lanes "$LANES" --arg sweep_slots "$SWEEP_SLOTS" --arg engram "$engram" \
  --arg cwd "$SERVE_DIR" --arg tok "$TOKENIZER" --arg model "$SERVED_MODEL" --arg log "$SERVE_DIR/ds4-native.log" \
  --argjson port "$PORT" '{
    exe: $exe,
    args: (["--backbone", $backbone, "--store", $store, "--checkpoint-dir", $checkpoint, "--engram-layout", $layout,
           "--dspark", $dspark, "--slots", $slots, "--ram-records", $ram, "--prior", $profile, "--ram-policy", $ram_policy,
           "--sweep-min", $sweep, "--checkpoint-gb", $ckpt, "--rewind-points", $points, "--lanes", $lanes,
           "--sweep-slots", $sweep_slots]
          + (if $depth == "" then [] else ["--replica-depth", $depth] end)
          + (if $engram == "" then [] else ["--engram", $engram] end)),
    cwd: $cwd, tokenizer: $tok, model_name: $model, gpu: [0, 1],
    sampling: {temperature: 1.0, top_p: 1.0}, reasoning_effort: "max",
    thinking_budget: 262144,
    port: $port, host: "0.0.0.0", log: $log
  }' >"$CONFIG.tmp"
mv -f "$CONFIG.tmp" "$CONFIG"

inference_prepare_api_key "${VLLM_API_KEY:-}"
ENVFILE="$INFERENCE_OPERATOR_HOME/.config/ds41-native/server.env"
inference_install_private_dir "$(dirname "$ENVFILE")"
inference_write_private_file "$ENVFILE" <<EOF
STRATA_API_KEY=$INFERENCE_API_KEY
EOF

extra_env=()
for kv in $NATIVE_EXTRA_ENV; do
  [[ "$kv" =~ ^[A-Z][A-Z0-9_]*=[^[:space:]]*$ ]] || die "NATIVE_EXTRA_ENV entry is not K=V: $kv"
  extra_env+=(-e "$kv")
done

# io_uring (the Expert store and Engram reads) needs seccomp lifted.
docker run -d --name "$NAME" --restart no \
  --label ai.peterstorm.inference.profile="$NAME" \
  --label ai.peterstorm.inference.served-model="$SERVED_MODEL" \
  --label ai.peterstorm.inference.backbone="$BACKBONE_SOURCE" \
  --label ai.peterstorm.inference.weights="$WEIGHTS" \
  --label ai.peterstorm.inference.checkpoint="$CHECKPOINT" \
  --label ai.peterstorm.inference.ds4n-commit="$DS4N_COMMIT" \
  --label ai.peterstorm.inference.maya-commit="$MAYA_COMMIT" \
  --label ai.peterstorm.inference.maya-serve="${MAYA_SERVE##*/}" \
  --label ai.peterstorm.inference.extra-env="$NATIVE_EXTRA_ENV" \
  --label ai.peterstorm.inference.ram-policy="$RAM_POLICY" \
  --label ai.peterstorm.inference.lanes="$LANES" \
  --label ai.peterstorm.inference.store-replicas="$STORE_REPLICAS" \
  --label ai.peterstorm.inference.engram="$engram" \
  --env-file "$ENVFILE" "${extra_env[@]}" \
  --gpus all --ipc host --network host --ulimit memlock=-1 --security-opt seccomp=unconfined \
  "${container_run[@]}" "${checkpoint_read[@]}" "${INFERENCE_REPLICA_MOUNTS[@]}" "${engram_read[@]}" -w "$MAYA_SERVE" \
  --entrypoint bash "$IMAGE" -c \
  "exec '$MAYA_DIR/.venv/bin/python' serve/server.py --engine strata --config '$CONFIG' --host 0.0.0.0 --port '$PORT' --fit-max-tokens" >/dev/null
echo "launched $NAME (model $SERVED_MODEL on :$PORT; loading takes a few minutes); logs: docker logs -f $NAME, $SERVE_DIR/ds4-native.log"

# --- back at boot once it has served (as the 1017 profile: never a crash loop at boot) --------------
deadline=$((SECONDS + ${STARTUP_TIMEOUT_SECONDS:-1800}))
until curl -fsS --connect-timeout 2 --max-time 5 -H "Authorization: Bearer $INFERENCE_API_KEY" \
  "http://127.0.0.1:$PORT/v1/models" 2>/dev/null | jq -e --arg m "$SERVED_MODEL" 'any(.data[]; .id == $m)' >/dev/null 2>&1; do
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] || die "$NAME exited while loading (restart=no): docker logs $NAME"
  ((SECONDS < deadline)) || die "$NAME did not serve $SERVED_MODEL within ${STARTUP_TIMEOUT_SECONDS:-1800}s (restart=no)"
  sleep 5
done
docker update --restart=unless-stopped "$NAME" >/dev/null || die "could not set $NAME to restart=unless-stopped"
echo "serving $SERVED_MODEL; $NAME comes back with Docker at boot (restart=unless-stopped) until stopped"
