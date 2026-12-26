#!/usr/bin/env bash
# Static contract for the DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw Flare profile
# (scripts/inference/deepseek/ds41-1214-trellismx/). Without Docker, a GPU or the network it
# proves that the 1214 pins agree with their checked-in manifest (digest, census, closure, the
# core and publisher files, both ranks' TP2 deployment, weight groups, expert extents and Engram
# tables); that they inherit the 1017 profile's trust and serving pins and override only the
# package, the runtime image (Flare 0.7.5), its names and its root, so the two profiles never share a container, model id,
# package root or boot receipt; that the run and switch scripts are wrappers that select the 1214
# pins (TRELLISMX_PROFILE=1214) through the shared scripts and so through the 1017 profile's gates
# and transaction; that the shared select-pins.sh defaults to 1017, refuses any other profile and
# is what every shared script sources; that the runtime env expands to one docker --env per
# entry (none for 1017); and that the container is catalogued, so the workstation gates know it.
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
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
INDEX="$ROOT/scripts/inference/INDEX.md"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE"
REVISION="41a528b85c6770efbc7ac4ad46d53ba7a280fc6c"
# Core v4 runs on stock Flare 0.7.5 (1017 stays on 0.7.4).
FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
FLARE_REVISION="a8f43fb90b323970912f578ec298d5910bc25878"
CONTAINER="ds41-1214-flash-trellismx-tp2"
SERVED="deepseek-v4.1-flash-1214-trellismx-tp2"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }

for script in "$DOWNLOAD" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done

# --- 1017's pins, before the override ------------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
base="$(bash -c "source '$SHARED/pins.sh'; printf '%s\n' \"\$TRELLISMX_FLARE_IMAGE\" \"\$TRELLISMX_SIGNING_KEY_FINGERPRINT\" \
  \"\$TRELLISMX_PUBLISHER\" \"\$TRELLISMX_DEPLOYMENT\" \"\${TRELLISMX_CARD_ARGS[*]}\" \"\$TRELLISMX_CONTAINER\" \"\$TRELLISMX_SERVED\" \
  \"\$TRELLISMX_DEFAULT_ROOT\" \"\$TRELLISMX_BOOT_RECEIPT_NAME\" \"\$TRELLISMX_PUBLISHER_KEYS_SHA256\" \"\$TRELLISMX_IMAGE\"")"
mapfile -t B <<<"$base"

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
! grep -Eq ' (weights/tp1|deployments/gb202-tp[12]-pool)/' "$MANIFEST" || fail "package.manifest holds another deployment's files"
grep -Eq "^$TRELLISMX_CORE_SHA256 [1-9][0-9]* model\.safetensors$" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
# The same key signs both packages: publisher.json is byte-identical to 1017's.
grep -Fxq "$TRELLISMX_PUBLISHER_KEYS_SHA256 480 publisher.json" "$MANIFEST" || fail "the publisher profile is not 1017's publisher.json"
for rank in 0 1; do
  for part in graphs kernels initial-state; do
    grep -Eq " deployments/gb202-tp2/rank-$rank/$part\.safetensors$" "$MANIFEST" || fail "manifest lacks rank $rank $part"
  done
  [ "$(grep -Ec " weights/tp2/rank-$rank/group-[0-9]{3}\.safetensors$" "$MANIFEST")" -ge 1 ] || fail "manifest lacks rank $rank's weight groups"
  [ "$(grep -Ec " weights/shard-0$rank/extents-experts-seg-[0-9]{3}\.safetensors$" "$MANIFEST")" -ge 1 ] \
    || fail "manifest lacks shard $rank's expert extents"
done
[ "$(grep -Ec ' weights/shard-0[01]/engram-[01]-(weights|scales)\.safetensors$' "$MANIFEST")" = 8 ] \
  || fail "manifest lacks the 8 Engram table files"

# --- inherited from 1017, overridden only where the profiles must differ ---------------
[ "$TRELLISMX_FLARE_IMAGE" = "$FLARE_IMAGE" ] && [ "$TRELLISMX_FLARE_VERSION" = 0.7.5 ] || fail "1214 core v4 must run the pinned Flare 0.7.5 runtime"
[ "$TRELLISMX_FLARE_IMAGE" != "${B[0]}" ] || fail "1214 core v4 must not run 1017's Flare 0.7.4"
[ "$TRELLISMX_FLARE_REVISION" = "$FLARE_REVISION" ] || fail "1214 core v4 must pin Flare 0.7.5's revision $FLARE_REVISION"
[ "${TRELLISMX_RUNTIME_ENV[*]}" = CUDA_DEVICE_MAX_CONNECTIONS=32 ] || fail "1214 must set the card's CUDA_DEVICE_MAX_CONNECTIONS=32"
[ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" = "${B[1]}" ] && [ "$TRELLISMX_PUBLISHER" = "${B[2]}" ] || fail "1214 must keep 1017's trust pins"
[ "$TRELLISMX_DEPLOYMENT" = "${B[3]}" ] && [ "${TRELLISMX_CARD_ARGS[*]}" = "${B[4]}" ] || fail "1214 must keep 1017's deployment and card arguments"
[ "$TRELLISMX_PUBLISHER_KEYS_SHA256" = "${B[9]}" ] || fail "1214 must keep 1017's publisher profile"
[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:flare-0.7.5-${FLARE_IMAGE: -64:12}" ] || fail "1214 image tag must name its Flare 0.7.5 digest"
[ "$TRELLISMX_CONTAINER" != "${B[5]}" ] || fail "1214 shares 1017's container"
[ "$TRELLISMX_SERVED" != "${B[6]}" ] || fail "1214 shares 1017's served model id"
[ "$TRELLISMX_DEFAULT_ROOT" != "${B[7]}" ] || fail "1214 shares 1017's package root"
[ "$TRELLISMX_BOOT_RECEIPT_NAME" != "${B[8]}" ] || fail "1214 shares 1017's boot receipt"
[ "$TRELLISMX_PROFILE_LABEL" = ds41-1214-trellismx ] || fail "the switch's label must name 1214"
# The Engram tables are read from the package while serving: local NVMe (the pool), never nvme2's
# full drive.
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
