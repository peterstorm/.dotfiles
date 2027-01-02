#!/usr/bin/env bash
# Static contract for Local Inference Lab's DeepSeek-V4.1-Flash-1214 BVT v4.1 HYB-E4M3 2.54 bpw
# Flare megakernel profile (scripts/inference/deepseek/ds41-1214-trellismx/). Without Docker, a GPU
# or the network it proves that the 1214 pins agree with their checked-in manifest (digest, census,
# closure: the one gb202-tp2 deployment, the core and publisher files, both ranks' TP2 metadata,
# the shared tensor groups, both canonical shards, and the 8 Engram table files); that they inherit Local Inference Lab's trust pins from 1017;
# that the runtime is LIL's pinned base image with the pinned Flare 0.8.0 release binary
# (Dockerfile.flare-binary); that the serving pins match Flare 0.8.0 (gb202-tp2, 16 of 32
# slots fitting 400K each inside 8.48M KV, MTP 7, no adaptive-verification flags); that the wrappers
# select TRELLISMX_PROFILE=1214 through the shared scripts; and that the container is catalogued and
# documented.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/scripts/inference/deepseek/ds41-1214-trellismx"
SHARED="$ROOT/scripts/inference/deepseek/ds41-trellismx"
PINS="$DIR/pins.sh"
MANIFEST="$DIR/package.manifest"
DOWNLOAD="$DIR/download-ds41-1214-trellismx.sh"
RUN="$DIR/run-ds41-1214-trellismx.sh"
SWITCH="$DIR/switch-ds41-1214-trellismx.sh"
DOCKERFILE="$SHARED/Dockerfile.flare-binary"
BUILD="$SHARED/build-ds41-trellismx-image.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
PI_MODELS="$ROOT/pi/models.json"
INDEX="$ROOT/scripts/inference/INDEX.md"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE"
REVISION="7101e1599a3fcf79fecd4937279029969d0b24b8"
# BVT v4.1 megakernel runs on Flare 0.8.0 (LIL's pinned 0.7.5 base image + upstream v0.8.0 binary).
FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
FLARE_BINARY_SHA256="58faeb0de9ca79742f5b4bddaa3dbe79d0823846c19bebf9bda9de080a8c573f"
FLARE_REVISION="73a95ac8c240535f869a648079dcdf17b6620189"
CONTAINER="ds41-1214-flash-trellismx-tp2"
SERVED="deepseek-v4.1-flash-1214-trellismx-tp2"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }

for script in "$DOWNLOAD" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done
bash -n "$PINS" || fail "pins.sh does not parse"

# --- 1017's pins, before the override ------------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
base="$(bash -c "source '$SHARED/pins.sh'; printf '%s\n' \"\$TRELLISMX_FLARE_IMAGE\" \"\$TRELLISMX_SIGNING_KEY_FINGERPRINT\" \
  \"\$TRELLISMX_PUBLISHER\" \"\$TRELLISMX_CONTAINER\" \"\$TRELLISMX_SERVED\" \
  \"\$TRELLISMX_DEFAULT_ROOT\" \"\$TRELLISMX_BOOT_RECEIPT_NAME\" \"\$TRELLISMX_PUBLISHER_KEYS_SHA256\"")"
IFS=$'\n' read -r -d '' \
  base_flare_image base_signing_key base_publisher base_container base_served \
  base_root base_boot_receipt base_publisher_keys_sha256 < <(printf '%s\0' "$base")

# --- the 1214 pins agree with the manifest ---------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-1214-trellismx/pins.sh
source "$PINS"
[ "$TRELLISMX_REPO" = "$REPO" ] && [ "$TRELLISMX_REVISION" = "$REVISION" ] || fail "pins.sh repo/revision changed"
[ "$TRELLISMX_CONTAINER" = "$CONTAINER" ] && [ "$TRELLISMX_SERVED" = "$SERVED" ] || fail "pins.sh container/served id changed"
[ "$(sha256sum "$MANIFEST" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || fail "package.manifest does not match TRELLISMX_MANIFEST_SHA256"
[ "$(trellismx_manifest_census <"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || fail "package.manifest census differs from pins.sh"
[ "$(cut -d' ' -f3 "$MANIFEST" | sort -u | wc -l)" = "$TRELLISMX_FILES" ] || fail "package.manifest names a path twice"
# No -q in a negated pipe: grep would stop at the first match, and cut's SIGPIPE would pass the check.
! cut -d' ' -f3 "$MANIFEST" | grep -E '^/|(^|/)\.\.(/|$)' || fail "package.manifest has an absolute or escaping path"
while read -r _sha _size path; do
  trellismx_in_closure "$path" || fail "package.manifest's $path is outside TRELLISMX_CLOSURE_PATTERNS"
done <"$MANIFEST"
for excluded in \
  assets/bench.svg \
  weights/tp1/rank-0/group-000.safetensors \
  weights/tp1/shared/group-000.safetensors \
  deployments/gb202-tp1-pool/rank-0/graphs.safetensors \
  deployments/gb202-tp2-pool/rank-0/graphs.safetensors \
  ../model.safetensors; do
  ! trellismx_in_closure "$excluded" || fail "TRELLISMX_CLOSURE_PATTERNS must exclude $excluded"
done
! grep -Eo ' deployments/[^/]+/' "$MANIFEST" | grep -vFx " deployments/$TRELLISMX_DEPLOYMENT/" >/dev/null \
  || fail "package.manifest holds a deployment that is not served"
grep -Eq "^$TRELLISMX_CORE_SHA256 [1-9][0-9]* model\.safetensors$" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
# The same Local Inference Lab key signs both packages: publisher.json is byte-identical to 1017's.
grep -Fxq "$TRELLISMX_PUBLISHER_KEYS_SHA256 480 publisher.json" "$MANIFEST" || fail "the publisher profile is not 1017's publisher.json"
for rank in 0 1; do
  for part in graphs kernels initial-state; do
    grep -Eq " deployments/$TRELLISMX_DEPLOYMENT/rank-$rank/$part\.safetensors$" "$MANIFEST" || fail "manifest lacks rank $rank $part"
  done
  [ "$(grep -Ec " weights/tp2/rank-$rank/[^/]+\.safetensors$" "$MANIFEST")" = 8 ] \
    || fail "manifest lacks rank $rank's 8 TP2 metadata files"
done
[ "$(grep -Ec " weights/tp2/shared/[^/]+\.safetensors$" "$MANIFEST")" = 1 ] || fail "manifest lacks the TP2 shared tensors"
[ "$(grep -Ec " weights/shared/group-[0-9]{3}\.safetensors$" "$MANIFEST")" = 6 ] || fail "manifest lacks the 6 shared tensor groups"
for shard in 00 01; do
  [ "$(grep -Ec " weights/shard-$shard/extents-experts-seg-[0-9]{3}\.safetensors$" "$MANIFEST")" = 40 ] \
    || fail "manifest lacks shard-$shard's 40 expert extents"
  [ "$(grep -Ec " weights/shard-$shard/group-[0-9]{3}\.safetensors$" "$MANIFEST")" = 8 ] \
    || fail "manifest lacks shard-$shard's 8 shard groups"
  [ "$(grep -Ec " weights/shard-$shard/[^/]+\.safetensors$" "$MANIFEST")" = 52 ] \
    || fail "manifest lacks some of shard-$shard's 52 files"
done
[ "$(grep -Ec " weights/shard-0[01]/engram-[01]-(weights|scales)\.safetensors$" "$MANIFEST")" = 8 ] \
  || fail "manifest lacks the 8 Engram table files"

# --- runtime: LIL's pinned base image + upstream Flare 0.8.0 release binary ------------
[ "$TRELLISMX_FLARE_IMAGE" = "$FLARE_IMAGE" ] && [ "$TRELLISMX_FLARE_VERSION" = 0.8.0 ] || fail "1214 BVT v4.1 must run the pinned Flare 0.8.0 runtime"
[ "$TRELLISMX_FLARE_IMAGE" != "$base_flare_image" ] || fail "1214 must not run 1017's Flare 0.7.4"
[ "$TRELLISMX_FLARE_REVISION" = "$FLARE_REVISION" ] || fail "1214 must pin Flare 0.8.0's revision $FLARE_REVISION"
[ "$TRELLISMX_DOCKERFILE" = Dockerfile.flare-binary ] || fail "1214 Flare 0.8.0 image must build with Dockerfile.flare-binary"
[ "$TRELLISMX_FLARE_BINARY_SHA256" = "$FLARE_BINARY_SHA256" ] || fail "Flare 0.8.0 binary sha256 changed"
[ "$TRELLISMX_FLARE_BINARY_URL" = "https://github.com/NVIDIA/hyperflare-inference/releases/download/v$TRELLISMX_FLARE_VERSION/flare-linux-amd64.tgz" ] \
  || fail "Flare binary URL must match NVIDIA/hyperflare-inference v$TRELLISMX_FLARE_VERSION"
[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:flare-0.8.0-${FLARE_IMAGE: -64:12}" ] || fail "1214 image tag must name its Flare 0.8.0 digest"
[ "${TRELLISMX_RUNTIME_ENV[*]}" = CUDA_DEVICE_MAX_CONNECTIONS=32 ] || fail "1214 must set the card's CUDA_DEVICE_MAX_CONNECTIONS=32"
contains "$DOCKERFILE" 'sha256sum -c -'
contains "$BUILD" '--build-arg "FLARE_BINARY_SHA256=$TRELLISMX_FLARE_BINARY_SHA256"'

# --- trust inherited from 1017; serving & profile pins for BVT v4.1 megakernel ---------
[ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" = "$base_signing_key" ] && [ "$TRELLISMX_PUBLISHER" = "$base_publisher" ] || fail "1214 must keep 1017's trust pins"
[ "$TRELLISMX_PUBLISHER_KEYS_SHA256" = "$base_publisher_keys_sha256" ] || fail "1214 must keep 1017's publisher profile"
[ "$TRELLISMX_DEPLOYMENT" = gb202-tp2 ] || fail "1214 BVT v4.1 serves the resident gb202-tp2 deployment"
[ "$TRELLISMX_CORE_SLOTS" = 32 ] && [ "$TRELLISMX_DEFAULT_CONCURRENCY" = 16 ] || fail "1214 BVT v4.1 is captured for 32 slots and serves 16"
[ "$(trellismx_resolve_concurrency "$TRELLISMX_DEFAULT_CONCURRENCY")" = 16 ] || fail "trellismx_resolve_concurrency rejected 1214's default concurrency"
[ "$(trellismx_resolve_concurrency 32)" = 32 ] || fail "trellismx_resolve_concurrency rejected 1214's 32-slot core cap"
! trellismx_resolve_concurrency 33 >/dev/null 2>&1 || fail "trellismx_resolve_concurrency accepted 33 slots (> 32)"
# Pi's catalog entry for deepseek carries the 400K cap, text+image input and max thinking,
# and every slot fits a full conversation inside the card's KV budget.
KV_TOKENS=8475904
context_cap="$(jq -er --arg id "$SERVED" '
  .providers["desktop-vllm"].models
  | map(select(.id == $id))
  | select(
      length == 1 and .[0].contextWindow == 400000 and .[0].input == ["text", "image"]
      and .[0].defaultThinkingLevel == "max" and .[0].compat.thinkingFormat == "deepseek"
    )
  | .[0].contextWindow
' "$PI_MODELS")" || fail "pi/models.json does not carry $SERVED with its 400K cap, text+image input and max thinking"
((TRELLISMX_DEFAULT_CONCURRENCY * context_cap <= KV_TOKENS)) || fail "$TRELLISMX_DEFAULT_CONCURRENCY slots at Pi's $context_cap tokens do not fit $KV_TOKENS KV tokens"
card=" ${TRELLISMX_CARD_ARGS[*]} "
for arg in '--mtp-draft-tokens 7 ' '--kv-cache-limit memory '; do
  [[ "$card" == *" $arg"* ]] || fail "TRELLISMX_CARD_ARGS lacks the card's $arg"
done
# Flare 0.8.0's CLI has no adaptive-verification flags: the core's own settings apply.
[[ "$card" != *adaptive-verification* && "$card" != *verification-token-budget* ]] \
  || fail "TRELLISMX_CARD_ARGS passes an adaptive-verification flag, which Flare 0.8.0's CLI refuses"
[ "$TRELLISMX_CONTAINER" != "$base_container" ] || fail "1214 shares 1017's container"
[ "$TRELLISMX_SERVED" != "$base_served" ] || fail "1214 shares 1017's served model id"
[ "$TRELLISMX_DEFAULT_ROOT" != "$base_root" ] || fail "1214 shares 1017's package root"
[ "$TRELLISMX_BOOT_RECEIPT_NAME" != "$base_boot_receipt" ] || fail "1214 shares 1017's boot receipt"
[ "$TRELLISMX_PROFILE_LABEL" = ds41-1214-trellismx ] || fail "the switch's label must name 1214"
# The Engram tables are read from the package while serving: local NVMe (the pool), 16K dataset.
[[ "$TRELLISMX_DEFAULT_ROOT" == /models/ds41/* ]] || fail "the 1214 package defaults to the pool"

# --- the wrappers select 1214 through the shared scripts -------------------------------
contains "$RUN" 'export TRELLISMX_PROFILE=1214'
contains "$RUN" '/../ds41-trellismx/run-ds41-trellismx.sh" "$@"'
contains "$SWITCH" 'export TRELLISMX_PROFILE=1214'
contains "$SWITCH" '/../ds41-trellismx/switch-ds41-trellismx.sh" "$@"'
contains "$DOWNLOAD" 'export TRELLISMX_PROFILE=1214'
contains "$DOWNLOAD" '/../ds41-trellismx/download-ds41-trellismx.sh" "$@"'
[ "$TRELLISMX_PACKAGE_RECEIPT_NAME" = trellismx-1214-package.txt ] || fail "1214 needs its own package receipt"
[ "$(TRELLISMX_PROFILE=1214 bash -c "source '$SHARED/select-pins.sh' && echo \$TRELLISMX_CONTAINER \$TRELLISMX_REPO \${TRELLISMX_PINS_DIR##*/}")" \
  = "$CONTAINER $REPO ds41-1214-trellismx" ] || fail "select-pins.sh does not select the 1214 pins and manifest"
[ "$(bash -c "source '$SHARED/select-pins.sh' && echo \$TRELLISMX_PROFILE \${TRELLISMX_PINS_DIR##*/}")" = "1017 ds41-trellismx" ] \
  || fail "select-pins.sh must default to the 1017 pins"
rc=0; err="$(TRELLISMX_PROFILE=../evil bash -c "source '$SHARED/select-pins.sh'" 2>&1)" || rc=$?
[ "$rc" = 2 ] && [[ "$err" == *"must be 1017, 1214, duo, nano or glimmer"* ]] || fail "select-pins.sh must refuse an unknown profile with exit 2 (rc=$rc)"
for shared in run-ds41-trellismx.sh switch-ds41-trellismx.sh build-ds41-trellismx-image.sh download-ds41-trellismx.sh; do
  contains "$SHARED/$shared" 'source "$SCRIPT_DIR/select-pins.sh"'
done

# --- the runtime env reaches docker run as --env flags ---------------------------------
# run-ds41-trellismx.sh expands TRELLISMX_RUNTIME_ENV (empty for 1017, the card's env for 1214)
# under set -u; the expansion must give no argument when empty and one --env=VALUE per entry.
EXPANSION='${TRELLISMX_RUNTIME_ENV[@]+"${TRELLISMX_RUNTIME_ENV[@]/#/--env=}"}'
contains "$SHARED/run-ds41-trellismx.sh" "$EXPANSION"
expand_env() { bash -uc "TRELLISMX_RUNTIME_ENV=($1); for a in $EXPANSION; do printf '[%s]' \"\$a\"; done"; }
[ "$(expand_env '')" = "" ] || fail "an empty TRELLISMX_RUNTIME_ENV must add no docker argument"
[ "$(expand_env "A=1 'B=2 c'")" = "[--env=A=1][--env=B=2 c]" ] || fail "TRELLISMX_RUNTIME_ENV must give one --env= per entry"

# --- catalogued; documented ------------------------------------------------------------
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
contains "$INDEX" "$SERVED"
contains "$INDEX" 'ds41-1214-trellismx-contract.sh'

echo "PASS: ds41-1214-trellismx contract"
