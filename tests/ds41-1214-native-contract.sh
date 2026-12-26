#!/usr/bin/env bash
# Contract for the DS4.1-1214 native profile (scripts/inference/deepseek/ds41-1214-native): its pins'
# pure functions, the build script's steps and refusals, and the launcher's preflight.
#
# The real scripts run against a Checkpoint and a model directory made in a temp dir, with stubs for
# docker, git, mountpoint, df and bun; the docker stub logs the container runs a script would start.
# No image, GPU, network or desktop is needed. The test proves:
#   - pins: the prune deletes exactly shards 1-43 (299,290,505,560 bytes) and keeps 44-48 and every
#     file that is not a shard; a step's shortfall keeps the margin; the download hands the hub
#     client the 64 files within its 50 GB limit and fetch-ranges.py the two Engram shards
#     (tests/test_ds41_1214_fetch_ranges.py tests the fetch itself);
#   - build: nothing runs without the verified Checkpoint; the store is marked built only when its
#     verification covered all 15,360 Experts; a step refuses without room; the prune refuses before
#     the store is verified and deletes only the Experts' shards; the Backbone must name the
#     Checkpoint; the Engram copy is written then checked; a done step is skipped;
#   - warmind: the edit rule names exactly layers 4-36's 132 attn.wo_b/shared_experts.w2 tensors;
#     WARMIND-1214's Backbone is fetched from jcartu's pinned revision only once DeepSeek's is built,
#     must name that revision, and is kept only when verify-derivative-backbone.py passes it against
#     DeepSeek's (tests/test_ds41_1214_verify_derivative_backbone.py tests the check); rebuilding
#     DeepSeek's Backbone takes WARMIND's mark away;
#   - launcher: it refuses what the build has not marked, a Backbone of another Checkpoint and an
#     engine that does not serve from a Checkpoint; preflight checks the copy against the
#     Checkpoint, mounted read-only; the launch passes --checkpoint-dir and --engram-layout;
#     WEIGHTS=warmind serves WARMIND's Backbone in its own container and refuses DeepSeek's.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/scripts/inference/deepseek/ds41-1214-native"
RUN="$DIR/run-ds41-1214-native.sh"
BUILD="$DIR/build-ds41-1214-native.sh"
fail() { echo "FAIL: $*" >&2; exit 1; }
bash -n "$RUN"
bash -n "$BUILD"

# --- pins: pure ------------------------------------------------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-1214-native/pins.sh
source "$DIR/pins.sh"
manifest="$(<"$DIR/checkpoint.manifest")"
pruned="$(ds41_1214_pruned_shards <<<"$manifest")"
[ "$(awk '{ n++; b += $1 } END { print n, b }' <<<"$pruned")" = "43 299290505560" ] || fail "the prune list: $pruned"
for n in $(seq 1 48); do
  shard="$(printf 'model-%05d-of-00048.safetensors' "$n")"
  if ((n >= 44)); then
    ds41_1214_is_kept_shard "$shard" || fail "$shard must be kept"
    ! grep -q " $shard$" <<<"$pruned" || fail "$shard must not be pruned"
  else
    grep -q " $shard$" <<<"$pruned" || fail "$shard must be pruned"
  fi
done
for name in config.json tokenizer.json model.safetensors.index.json model-00000-of-00048.safetensors \
  model-00049-of-00048.safetensors model-00044-of-00047.safetensors; do
  ! ds41_1214_is_shard "$name" || fail "$name is not one of the 48 shards"
done
margin="$DS41_1214_FREE_MARGIN_BYTES"
[ "$(ds41_1214_step_shortfall $((100 + margin)) 100)" = 0 ] || fail "room for the write and the margin is enough"
[ "$(ds41_1214_step_shortfall $((99 + margin)) 100)" = 1 ] || fail "a byte short is a byte short"
[ "$(ds41_1214_step_shortfall 0 100)" = $((100 + margin)) ] || fail "the shortfall from nothing"
[ "$DS41_1214_EXPERTS" = $((40 * 384)) ] || fail "the store holds 384 Experts in each of 40 layers"
# The download: the hub client takes every file within its 50 GB limit, range requests the two
# Engram shards over it; together exactly the manifest.
hub="$(ds41_1214_hub_files <<<"$manifest")"
ranged="$(ds41_1214_ranged_files <<<"$manifest")"
[ "$(wc -l <<<"$hub")" = 64 ] || fail "the hub client's files: $hub"
[ "$ranged" = "101535150936 model-00047-of-00048.safetensors
101537926640 model-00048-of-00048.safetensors" ] || fail "the ranged files: $ranged"
[ "$( { cat <<<"$hub"; awk '{ print $2 }' <<<"$ranged"; } | sort)" = "$(awk 'NF { print $3 }' <<<"$manifest" | sort)" ] ||
  fail "the hub and ranged files are not the manifest"
grep -Fq 'python -I /fetch-ranges.py "https://huggingface.co/$DS41_1214_REPO/resolve/$DS41_1214_REVISION" /hf$RANGED' "$DIR/download-ds41-1214.sh" ||
  fail "the download does not fetch the ranged files"
grep -Fq -- '-v "$SCRIPT_DIR/fetch-ranges.py:/fetch-ranges.py:ro"' "$DIR/download-ds41-1214.sh" || fail "the download does not mount fetch-ranges.py"

# --- a Checkpoint, a model directory and stubs -----------------------------------------------------
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
checkpoint="$DS41_1214_REPO@$DS41_1214_REVISION"
c12="${DS41_1214_DS4N_COMMIT:0:12}"
nvme2="$tmp/nvme2" hf="$tmp/nvme2/ds41-1214/hf" models="$tmp/models" native="$tmp/models/native-1214"
copy="$tmp/nvme2/ds41-1214/engram.ds4n" stubs="$tmp/stubs" log="$tmp/runs.log"
mkdir -p "$hf" "$native/bin" "$native/tools-$c12/engram-layout" "$native/tools-$c12/hf-backbone" "$stubs"
while read -r _ size path; do
  mkdir -p "$(dirname "$hf/$path")"
  : >"$hf/$path"
done <<<"$manifest"

# A safetensors header naming SOURCE.
safetensors_naming() {
  local json="{\"__metadata__\":{\"source\":\"$2\"}}"
  { printf '%b' "\\x$(printf %02x "${#json}")\\0\\0\\0\\0\\0\\0\\0"; printf %s "$json"; } >"$1"
}

cat >"$stubs/docker" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  image) exit 0 ;;
  inspect) echo "Error: No such object: ${*: -1}" >&2; exit 1 ;;
  run) printf '%s\n' "$*" >>"$STUB_LOG"
       for a in "$@"; do
         case "$a" in
           --verify) echo "${STUB_VERIFY:-}"; exit 0 ;;
           --check) exit "${STUB_CHECK_STATUS:-0}" ;;
           /verify.py) exit "${STUB_DERIVATIVE_STATUS:-0}" ;;
         esac
       done
       exit 0 ;;
  *) exit 0 ;;
esac
EOF
printf '#!/bin/sh\nexit 0\n' >"$stubs/git"
printf '#!/bin/sh\nexit 0\n' >"$stubs/mountpoint"
# systemctl is-active --quiet UNIT: only STUB_COMFYUI runs.
printf '#!/bin/sh\n[ "$3" = "${STUB_COMFYUI:-none}" ]\n' >"$stubs/systemctl"
# df --output=avail -B1 PATH: STUB_FREE bytes on every file system.
printf '#!/bin/sh\necho Avail\necho "${STUB_FREE:-999999999999999}"\n' >"$stubs/df"
# bun hf-backbone/cli.ts plan|download ...: the download writes a Backbone naming STUB_SOURCE.
cat >"$stubs/bun" <<EOF
#!/usr/bin/env bash
echo "bun \$*" >>"\$STUB_LOG"
if [ "\$2" = download ]; then
  json="{\"__metadata__\":{\"source\":\"\$STUB_SOURCE\"}}"
  { printf '%b' "\\\\x\$(printf %02x "\${#json}")\\\\0\\\\0\\\\0\\\\0\\\\0\\\\0\\\\0"; printf %s "\$json"; } >"\$4"
fi
EOF
printf '#!/bin/sh\necho "layout $*" >>"$STUB_LOG"\n' >"$native/tools-$c12/engram-layout/run.sh"
chmod +x "$stubs"/* "$native/tools-$c12/engram-layout/run.sh"
for t in ds4n-store-build ds4n-engram-copy; do printf '#!/bin/sh\n' >"$native/bin/$t-$c12"; chmod +x "$native/bin/$t-$c12"; done

# build ENV... -- ARGS: the build script's output in $out, its status in $status, the runs in $runs.
build() {
  local env=()
  while [ "$1" != -- ]; do env+=("$1"); shift; done
  shift
  : >"$log"
  status=0
  out="$(env PATH="$stubs:$PATH" HOME="$tmp" STUB_LOG="$log" HF="$hf" NATIVE="$native" ENGRAM="$copy" \
    STUB_SOURCE="$checkpoint" "${env[@]}" bash "$BUILD" "$@" 2>&1)" || status=$?
  runs="$(cat "$log")"
}
build_passes() { build "$@"; [ "$status" = 0 ] || fail "expected success for build $*: ($status) $out"; }
build_dies() { # PATTERN ENV... -- ARGS
  local want="$1"; shift
  build "$@"
  [ "$status" != 0 ] || fail "expected a refusal for build $*: $out"
  [[ "$out" == *"$want"* ]] || fail "expected \"$want\" for build $*: $out"
}
warmind="$DS41_1214_WARMIND_SOURCE"
marked() { [ "$(cat "$native/.built-$1" 2>/dev/null)" = "$( [ "$1" = warmind ] && echo "$warmind" || echo "$checkpoint")" ]; }
all_verified="verified 15360 Experts (layers 0 1 2) in 9.0 s, 3.00 GB/s source, all records identical"

# --- build: refusals before anything runs ----------------------------------------------------------
build_dies "holds no verified $checkpoint" -- --all
[ -z "$runs" ] || fail "a build ran without the verified Checkpoint: $runs"
echo "$checkpoint" >"$hf/.download-complete"
build_dies "usage:" -- everything
build_passes -- --plan
[[ "$out" == *"layout: to do"*"engram: to do"* ]] || fail "the plan: $out"
build_dies "prune deletes the Experts' shards" -- prune
[ -e "$hf/model-00003-of-00048.safetensors" ] || fail "a refused prune deleted a shard"

# --- build: the store is done only when every Expert was verified ----------------------------------
build_dies "did not cover all 15360 Experts" STUB_VERIFY="verified 1152 Experts (layers 0 19 39) in 6.9 s, 3.13 GB/s source, all records identical" -- store
! marked store || fail "a partial verification marked the store built"
build_dies "did not cover all 15360 Experts" STUB_VERIFY="verified 15360 Experts (layers 0) in 1 s, 3 GB/s source, MISMATCHES FOUND" -- store
build_dies "free" STUB_FREE=1000 STUB_VERIFY="$all_verified" -- store
[ -z "$runs" ] || fail "a store build without room ran: $runs"
build_passes STUB_VERIFY="$all_verified" -- store
marked store || fail "the verified store is not marked"
[[ "$runs" == *"--security-opt seccomp=unconfined"*"-v $hf:$hf:ro"*"ds4n-store-build-$c12 --out $native/experts.ds4n --source-revision $checkpoint --threads 16 $hf"* ]] ||
  fail "the store build's run: $runs"
[[ "$runs" == *"--out $native/experts.ds4n --verify --threads 16 $hf"* ]] || fail "the store's verification: $runs"

# --- build: the Backbone names the Checkpoint -------------------------------------------------------
build_dies "does not name $checkpoint" STUB_SOURCE="deepseek-ai/DeepSeek-V4.1-Flash-1017@1bae0e1088993b9b82de08f59de5be5a34e42170" -- backbone
if [ -e "$native/backbone.safetensors" ] || marked backbone; then fail "another Checkpoint's Backbone was kept"; fi
build_dies "build backbone first" STUB_SOURCE="$warmind" -- warmind
[ -z "$runs" ] || fail "warmind ran before DeepSeek's Backbone was built: $runs"
build_passes -- backbone
marked backbone && [ -f "$native/backbone.safetensors.sha256" ] || fail "the Backbone is not marked: $out"
[[ "$runs" == *"bun hf-backbone/cli.ts plan $DS41_1214_REPO $DS41_1214_REVISION "* ]] || fail "the Backbone's plan: $runs"

# --- build: WARMIND's Backbone names jcartu's revision and passes the check against DeepSeek's -----
[ "$DS41_1214_WARMIND_EDITED" = 132 ] || fail "WARMIND-1214 edits 132 tensors (33 layers x 4)"
# The real edit rule, over Backbone-shaped names of all 43 layers: exactly the 132 of layers 4-36's
# attn.wo_b and ffn.shared_experts.w2 (weights and scales), never layer 3 or 37 or another family.
rule_names="$(for l in $(seq 0 42); do for t in attn.wo_b ffn.shared_experts.w2 attn.wq_a ffn.shared_experts.w1; do
  for p in weight scale; do echo "layers.$l.$t.$p"; done; done; done)"
matched="$(grep -Ex "$DS41_1214_WARMIND_EDITED_RE" <<<"$rule_names")"
[ "$(wc -l <<<"$matched")" = 132 ] || fail "the edit rule names $(wc -l <<<"$matched") tensors, not 132"
for name in layers.4.attn.wo_b.weight layers.36.ffn.shared_experts.w2.scale; do
  grep -Fxq "$name" <<<"$matched" || fail "the edit rule misses $name"
done
! grep -Eq '^layers\.(3|37)\.|\.(wq_a|w1)\.' <<<"$matched" || fail "the edit rule names a tensor outside layers 4-36's two families"
build_dies "does not name $warmind" -- warmind
build_dies "declared edits" STUB_SOURCE="$warmind" STUB_DERIVATIVE_STATUS=1 -- warmind
if [ -e "$native/warmind/backbone.safetensors" ] || marked warmind; then fail "a WARMIND Backbone that failed the check was kept"; fi
build_passes STUB_SOURCE="$warmind" -- warmind
marked warmind && [ -f "$native/warmind/backbone.safetensors.sha256" ] || fail "WARMIND's Backbone is not marked: $out"
[[ "$runs" == *"bun hf-backbone/cli.ts plan $DS41_1214_WARMIND_REPO $DS41_1214_WARMIND_REVISION $native/warmind/backbone-plan.json"* ]] ||
  fail "WARMIND's plan: $runs"
[[ "$runs" == *"-v $DIR/verify-derivative-backbone.py:/verify.py:ro ds4-native-dev:2 python3 -I /verify.py --edited $DS41_1214_WARMIND_EDITED_RE --count 132 $native/backbone.safetensors $native/warmind/backbone.safetensors.part"* ]] ||
  fail "WARMIND's check: $runs"
# WARMIND's Backbone was checked against DeepSeek's: rebuilding DeepSeek's takes WARMIND's mark away.
build_passes -- backbone
! marked warmind || fail "a rebuilt DeepSeek Backbone left WARMIND's check standing"
build_passes STUB_SOURCE="$warmind" -- warmind
marked warmind || fail "WARMIND's Backbone is not marked again after its re-check"

# --- build: the prune deletes the Experts' shards and nothing else ----------------------------------
build_passes -- prune
for n in $(seq 1 48); do
  shard="$hf/$(printf 'model-%05d-of-00048.safetensors' "$n")"
  if ((n >= 44)); then [ -e "$shard" ] || fail "the prune deleted $shard"; else [ ! -e "$shard" ] || fail "the prune kept $shard"; fi
done
for f in config.json model.safetensors.index.json tokenizer.json .download-complete; do
  [ -e "$hf/$f" ] || fail "the prune deleted $f"
done

# --- build: the Engram copy, written then checked ---------------------------------------------------
build_dies "does not" STUB_CHECK_STATUS=1 -- engram
! marked engram || fail "a copy that does not check was marked"
build_passes -- engram
[[ "$runs" == *"-v $(dirname "$copy"):$(dirname "$copy") "*"ds4n-engram-copy-$c12 --out $copy $hf"*"-v $(dirname "$copy"):$(dirname "$copy"):ro "*"ds4n-engram-copy-$c12 --check $copy $hf"* ]] ||
  fail "the copy's runs: $runs"

# --- build: --all does what is left, once -----------------------------------------------------------
build_passes -- --all
[[ "$out" == *"== layout"$'\n'*"layout: done"* && "$out" == *"store: already done"*"engram: already done"* ]] || fail "--all: $out"
[[ "$runs" == "layout --checkpoint $hf --source $checkpoint --out $native/engram-layout.safetensors" ]] || fail "--all ran more than the layout: $runs"
build_passes -- --all
[ -z "$runs" ] || fail "a second --all ran something: $runs"

# --- launcher ----------------------------------------------------------------------------------------
maya_commit="$(sed -n 's/^MAYA_COMMIT="\([0-9a-f]\{40\}\)"$/\1/p' "$RUN")"
[ -n "$maya_commit" ] || fail "MAYA_COMMIT is not a full commit"
patch_sha="$(sha256sum "$DIR/../ds41-1017-native/maya-serve.patch" | cut -c1-12)"
maya_serve="$models/native/maya-${maya_commit:0:12}-$patch_sha"
mkdir -p "$models/project-maya/.venv" "$models/baseline" "$native/serve/tokenizer" "$maya_serve"
touch "$models/project-maya/.venv/pyvenv.cfg" "$models/baseline/maya-expert-profile.bin" "$native/experts.ds4n" \
  "$native/engram-layout.safetensors" "$native/serve/tokenizer/vocab.json" "$native/serve/tokenizer/chat_template.jinja" \
  "$maya_serve/.installed" "$copy"
engine="$native/bin/ds4n-serve-$c12"
engine_usage() { printf '%s\nnot a replica of it\n' "$1" >"$engine"; chmod +x "$engine"; echo "$DS41_1214_DS4N_COMMIT" >"$engine.commit"; }
engine_usage 'usage: ds4n-serve --serve --backbone B --store S[,S...] --checkpoint-dir DIR --engram-layout FILE [--engram PATH]'

launch() {
  local env=()
  while [ "$1" != -- ]; do env+=("$1"); shift; done
  shift
  : >"$log"
  status=0
  out="$(env PATH="$stubs:$PATH" STUB_LOG="$log" MODELS_DIR="$models" NATIVE="$native" HF="$hf" NVME2="$nvme2" \
    ENGRAM="$copy" STORE_REPLICAS= "${env[@]}" bash "$RUN" "$@" 2>&1)" || status=$?
  runs="$(cat "$log")"
}
launch_passes() { launch "$@"; [ "$status" = 0 ] || fail "expected success for launch $*: ($status) $out"; }
launch_dies() {
  local want="$1"; shift
  launch "$@"
  [ "$status" != 0 ] || fail "expected a refusal for launch $*: $out"
  [[ "$out" == *"$want"* ]] || fail "expected \"$want\" for launch $*: $out"
}

launch_passes -- --preflight
[[ "$out" == *"preflight: PASS"*"$checkpoint"*"Engram rows $copy"* ]] || fail "preflight: $out"
[[ "$runs" == *"--security-opt seccomp=unconfined -v $nvme2/ds41-1214:$nvme2/ds41-1214:ro "*"ds4n-engram-copy-$c12 --check $copy $hf"* ]] ||
  fail "preflight's check of the copy: $runs"
launch_passes ENGRAM= -- --preflight
[[ "$out" == *"Engram rows from the Checkpoint"* && -z "$runs" ]] || fail "preflight without a copy: $out $runs"
launch_dies "does not check against" STUB_CHECK_STATUS=1 -- --preflight
# ComfyUI on GPU 1 is known before anything stops: the preflight switch-primary.sh runs refuses it.
for unit in comfyui.service comfyui-qwen21.service; do
  launch_dies "$unit is active; stop it before reserving GPU 1" STUB_COMFYUI="$unit" -- --preflight
  [ -z "$runs" ] || fail "a refused preflight ran a container: $runs"
done
launch_dies "ENGRAM is an absolute path" ENGRAM=relative -- --preflight
launch_dies "is the file $native/experts.ds4n is" ENGRAM="$native/experts.ds4n" -- --preflight

rm "$native/.built-layout"
launch_dies "layout is not built for $checkpoint" -- --preflight
echo "$checkpoint" >"$native/.built-layout"
safetensors_naming "$native/backbone.safetensors" "deepseek-ai/DeepSeek-V4.1-Flash-1017@1bae0e1088993b9b82de08f59de5be5a34e42170"
launch_dies "is not $checkpoint's Backbone" -- --preflight
safetensors_naming "$native/backbone.safetensors" "$checkpoint"
engine_usage 'usage: ds4n-serve --serve --backbone B --store S[,S...] --gguf G [--engram PATH]'
launch_dies "does not serve from a Checkpoint" -- --preflight
engine_usage 'usage: ds4n-serve --serve --backbone B --store S[,S...] --checkpoint-dir DIR --engram-layout FILE [--engram PATH]'
rm "$hf/.download-complete"
launch_dies "holds no verified $checkpoint" -- --preflight
echo "$checkpoint" >"$hf/.download-complete"
rm "$hf/model-00047-of-00048.safetensors"
launch_dies "missing $hf/model-00047-of-00048.safetensors" -- --preflight
: >"$hf/model-00047-of-00048.safetensors"
launch_passes -- --preflight
[[ "$out" == *"deepseek Backbone $checkpoint, container ds41-1214-native"* ]] || fail "the default serves DeepSeek's Backbone: $out"

# --- launcher: WEIGHTS=warmind ----------------------------------------------------------------------
launch_dies "WEIGHTS is deepseek or warmind" WEIGHTS=warmind-1017 -- --preflight
rm "$native/.built-warmind"
launch_dies "warmind is not built for $warmind" WEIGHTS=warmind -- --preflight
echo "$warmind" >"$native/.built-warmind"
safetensors_naming "$native/warmind/backbone.safetensors" "$checkpoint"
launch_dies "is not $warmind's Backbone (WEIGHTS=warmind)" WEIGHTS=warmind -- --preflight
safetensors_naming "$native/warmind/backbone.safetensors" "$warmind"
launch_passes WEIGHTS=warmind -- --preflight
[[ "$out" == *"warmind Backbone $warmind, container ds41-1214-warmind-native"* ]] || fail "WEIGHTS=warmind preflight: $out"
# --stop stops the container WEIGHTS names, before any pin is checked.
launch_passes WEIGHTS=warmind -- --stop
[[ "$out" == "stopped ds41-1214-warmind-native" ]] || fail "WEIGHTS=warmind --stop: $out"
launch_passes -- --stop
[[ "$out" == "stopped ds41-1214-native" ]] || fail "--stop: $out"

# --- launcher: what the launch hands the engine (static) --------------------------------------------
contains() { grep -Fq -- "$1" "$RUN" || fail "the launcher is missing: $1"; }
contains '"--checkpoint-dir", $checkpoint, "--engram-layout", $layout,'
contains '+ (if $engram == "" then [] else ["--engram", $engram] end)),'
contains '"${container_run[@]}" "${checkpoint_read[@]}" "${INFERENCE_REPLICA_MOUNTS[@]}" "${engram_read[@]}" -w "$MAYA_SERVE"'
contains '--label ai.peterstorm.inference.checkpoint="$CHECKPOINT"'
contains 'NAME="ds41-1214-native"'
contains 'SERVED_MODEL="deepseek-v4.1-flash-1214-native"'
contains 'NAME="ds41-1214-warmind-native"'
contains 'SERVED_MODEL="warmind-1214-native"'
contains '--label ai.peterstorm.inference.backbone="$BACKBONE_SOURCE"'
for container in ds41-1214-native ds41-1214-warmind-native; do
  grep -q "^  $container\$" "$ROOT/scripts/inference/shared/inference-profile-catalog.sh" ||
    fail "the profile catalog does not know $container (switch-primary would not see it hold the GPUs)"
done

echo "ds41-1214-native contract: PASS"
