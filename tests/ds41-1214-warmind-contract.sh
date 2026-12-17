#!/usr/bin/env bash
# Static contract for the WARMIND-1214 TrellisMX 2.35 bpw DUO Flare profile
# (scripts/inference/deepseek/ds41-1214-warmind/). Without Docker, a GPU or the network it proves
# that the WARMIND pins agree with their checked-in manifest (digest, census, closure, the core
# and publisher files, both ranks' TP2 deployment, weight groups, expert extents and Engram
# tables); that they inherit the 1017 profile's closure, card arguments and host budgets and
# override the package, the trust pins, the runtime (0.7.5 and its environment) and the names and
# root, so no two profiles share a container, model id, package root, boot receipt or image; that
# the run and switch scripts are wrappers that select these pins (TRELLISMX_PROFILE=warmind)
# through the shared scripts, which also build its image and pass its environment (the expansion
# itself is evaluated); that select-pins still refuses an unknown profile and defaults to 1017; that
# the seed script removes exactly the source package's files outside the manifest and refuses a
# package that is not the 1214 one its pins name; that its dataset is declared; and that the
# container is catalogued and the profile indexed.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/scripts/inference/deepseek/ds41-1214-warmind"
SHARED="$ROOT/scripts/inference/deepseek/ds41-trellismx"
SIBLING="$ROOT/scripts/inference/deepseek/ds41-1214-trellismx"
PINS="$DIR/pins.sh"
MANIFEST="$DIR/package.manifest"
DOWNLOAD="$DIR/download-ds41-1214-warmind.sh"
SEED="$DIR/seed-ds41-1214-warmind.sh"
RUN="$DIR/run-ds41-1214-warmind.sh"
SWITCH="$DIR/switch-ds41-1214-warmind.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
INDEX="$ROOT/scripts/inference/INDEX.md"
DISKS="$ROOT/machines/desktop/disks.nix"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202"
REVISION="0637088acbde4dcf5a3e17bb2c9d6d44964b94c5"
CONTAINER="ds41-1214-flash-warmind-tp2"
SERVED="deepseek-v4.1-flash-1214-warmind-tp2"
FLARE_VERSION="0.7.5"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }

for script in "$DOWNLOAD" "$SEED" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done

# --- the 1017 and 1214 pins, for comparison --------------------------------------------
pins_of() {
  bash -c "source '$1'; printf '%s\n' \"\$TRELLISMX_DEPLOYMENT\" \"\${TRELLISMX_CARD_ARGS[*]}\" \
    \"\${TRELLISMX_CLOSURE_PATTERNS[*]}\" \"\$TRELLISMX_CORE_SLOTS\" \"\$TRELLISMX_HOST_BASE_GIB\" \
    \"\$TRELLISMX_CONTAINER\" \"\$TRELLISMX_SERVED\" \"\$TRELLISMX_DEFAULT_ROOT\" \"\$TRELLISMX_BOOT_RECEIPT_NAME\" \
    \"\$TRELLISMX_IMAGE\" \"\$TRELLISMX_SIGNING_KEY_FINGERPRINT\" \"\${TRELLISMX_RUNTIME_ENV[*]}\""
}
# pins_of's fields, in its printf order: B is 1017's, S is 1214's.
F_DEPLOYMENT=0 F_CARD_ARGS=1 F_CLOSURE=2 F_CORE_SLOTS=3 F_HOST_BASE=4 F_CONTAINER=5 F_SERVED=6
F_ROOT=7 F_RECEIPT=8 F_IMAGE=9 F_KEY_FPR=10 F_RUNTIME_ENV=11
mapfile -t B <<<"$(pins_of "$SHARED/pins.sh")"
mapfile -t S <<<"$(pins_of "$SIBLING/pins.sh")"

# --- the WARMIND pins agree with the manifest ------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-1214-warmind/pins.sh
source "$PINS"
[ "$TRELLISMX_REPO" = "$REPO" ] && [ "$TRELLISMX_REVISION" = "$REVISION" ] || fail "pins.sh repo/revision changed"
[ "$TRELLISMX_CONTAINER" = "$CONTAINER" ] && [ "$TRELLISMX_SERVED" = "$SERVED" ] || fail "pins.sh container/served id changed"
[ "$(sha256sum "$MANIFEST" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || fail "package.manifest does not match TRELLISMX_MANIFEST_SHA256"
[ "$(trellismx_manifest_census <"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || fail "package.manifest census differs from pins.sh"
[ "$(cut -d' ' -f3 "$MANIFEST" | sort -u | wc -l)" = "$TRELLISMX_FILES" ] || fail "package.manifest names a path twice"
! cut -d' ' -f3 "$MANIFEST" | grep -Eq '^/|(^|/)\.\.(/|$)' || fail "package.manifest has an absolute or escaping path"
while read -r _sha _size path; do
  trellismx_in_closure "$path" || fail "package.manifest's $path is outside TRELLISMX_CLOSURE_PATTERNS"
done <"$MANIFEST"
! grep -Eq ' (weights/tp1|deployments/gb202-tp[12]-pool)/' "$MANIFEST" || fail "package.manifest holds another deployment's files"
grep -Eq "^$TRELLISMX_CORE_SHA256 [1-9][0-9]* model\.safetensors$" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
grep -Eq "^$TRELLISMX_PUBLISHER_KEYS_SHA256 [1-9][0-9]* publisher\.json$" "$MANIFEST" || fail "the publisher profile is not the manifest's publisher.json"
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
# The seed is worth it only while the Engram tables are 1214's own: the same bytes as core v3.
[ "$(grep -E ' weights/shard-0[01]/engram-' "$MANIFEST" | cut -d' ' -f1 | grep -cFxf <(cut -d' ' -f1 "$SIBLING/package.manifest"))" = 8 ] \
  || fail "the Engram tables are no longer core v3's; seeding from 1214 would not save the download"

# --- the trust pins: the fingerprint is the key's sha256 -------------------------------
[[ "$TRELLISMX_SIGNING_PUBLIC_KEY" =~ ^[0-9a-f]{64}$ ]] || fail "TRELLISMX_SIGNING_PUBLIC_KEY is not 32 bytes of hex"
# shellcheck disable=SC2059 # the format is the key as \xNN escapes, on purpose
[ "$(printf "$(sed 's/../\\x&/g' <<<"$TRELLISMX_SIGNING_PUBLIC_KEY")" | sha256sum | cut -d' ' -f1)" = "$TRELLISMX_SIGNING_KEY_FINGERPRINT" ] \
  || fail "TRELLISMX_SIGNING_KEY_FINGERPRINT is not the sha256 of TRELLISMX_SIGNING_PUBLIC_KEY"
[ "$TRELLISMX_PUBLISHER" = jcartu ] || fail "the publisher namespace must be jcartu"
[ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" != "${B[F_KEY_FPR]}" ] || fail "WARMIND cannot carry Local Inference Lab's key"

# --- the runtime: 0.7.5, its own image, the card's environment -------------------------
[ "$TRELLISMX_FLARE_VERSION" = "$FLARE_VERSION" ] || fail "WARMIND must pin Flare $FLARE_VERSION"
[[ "$TRELLISMX_FLARE_IMAGE" =~ ^ghcr\.io/local-inference-lab/flare@sha256:[0-9a-f]{64}$ ]] || fail "the Flare image must be pinned by digest"
[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:flare-$FLARE_VERSION-${TRELLISMX_FLARE_IMAGE: -64:12}" ] || fail "TRELLISMX_IMAGE is not derived from the 0.7.5 pin"
# 1214 core v4 runs the same stock 0.7.5 (its pins); the tag derives from the digest, so sharing it is
# sharing the runtime. Only 1017 (0.7.4) must differ.
[ "$TRELLISMX_IMAGE" != "${B[F_IMAGE]}" ] || fail "WARMIND shares 1017's image tag"
[ "${TRELLISMX_RUNTIME_ENV[*]}" = "CUDA_DEVICE_MAX_CONNECTIONS=32" ] || fail "WARMIND must set the card's CUDA_DEVICE_MAX_CONNECTIONS=32"
# ${…:-}: an empty last field is dropped by the command substitution's trailing-newline strip.
[ -z "${B[F_RUNTIME_ENV]:-}" ] || fail "1017 must keep an empty runtime environment"

# --- inherited where the package is the same shape -------------------------------------
[ "$TRELLISMX_DEPLOYMENT" = "${B[F_DEPLOYMENT]}" ] && [ "${TRELLISMX_CARD_ARGS[*]}" = "${B[F_CARD_ARGS]}" ] || fail "WARMIND must keep 1017's deployment and card arguments"
[ "${TRELLISMX_CLOSURE_PATTERNS[*]}" = "${B[F_CLOSURE]}" ] || fail "WARMIND must keep 1017's closure patterns"
[ "$TRELLISMX_CORE_SLOTS" = "${B[F_CORE_SLOTS]}" ] && [ "$TRELLISMX_HOST_BASE_GIB" = "${B[F_HOST_BASE]}" ] || fail "WARMIND must keep 1017's slots and host budget"

# --- distinct from both siblings ---------------------------------------------------------
declare -A OWN=([$F_CONTAINER]="$TRELLISMX_CONTAINER" [$F_SERVED]="$TRELLISMX_SERVED"
  [$F_ROOT]="$TRELLISMX_DEFAULT_ROOT" [$F_RECEIPT]="$TRELLISMX_BOOT_RECEIPT_NAME")
for f in "${!OWN[@]}"; do
  [ "${OWN[$f]}" != "${B[f]}" ] && [ "${OWN[$f]}" != "${S[f]}" ] || fail "WARMIND shares a sibling's ${OWN[$f]}"
done
[ "$TRELLISMX_PROFILE_LABEL" = ds41-1214-warmind ] || fail "the switch's label must name WARMIND"
[[ "$TRELLISMX_DEFAULT_ROOT" == /models/ds41/* ]] || fail "the WARMIND package defaults to the pool"

# --- the wrappers select WARMIND through the shared scripts ----------------------------
contains "$RUN" 'export TRELLISMX_PROFILE=warmind'
contains "$RUN" '/../ds41-trellismx/run-ds41-trellismx.sh" "$@"'
contains "$SWITCH" 'export TRELLISMX_PROFILE=warmind'
contains "$SWITCH" '/../ds41-trellismx/switch-ds41-trellismx.sh" "$@"'
[ "$(TRELLISMX_PROFILE=warmind bash -c "source '$SHARED/select-pins.sh' && echo \$TRELLISMX_CONTAINER \$TRELLISMX_REPO \${TRELLISMX_PINS_DIR##*/}")" \
  = "$CONTAINER $REPO ds41-1214-warmind" ] || fail "select-pins.sh does not select the WARMIND pins and manifest"
contains "$SHARED/build-ds41-trellismx-image.sh" 'source "$SCRIPT_DIR/select-pins.sh"'
# The run script hands the runtime environment to docker as --env= flags: the expansion it uses,
# evaluated under set -u for none (1017, 1214) and for several entries, one of them with a space.
RUNTIME_ENV_EXPANSION='${TRELLISMX_RUNTIME_ENV[@]+"${TRELLISMX_RUNTIME_ENV[@]/#/--env=}"}'
contains "$SHARED/run-ds41-trellismx.sh" "$RUNTIME_ENV_EXPANSION"
[ "$(bash -uc "TRELLISMX_RUNTIME_ENV=(); set -- $RUNTIME_ENV_EXPANSION; echo \$#")" = 0 ] ||
  fail "an empty runtime environment must add no docker argument"
[ "$(bash -uc "TRELLISMX_RUNTIME_ENV=(A=1 'B=2 c'); printf '[%s]' $RUNTIME_ENV_EXPANSION")" = "[--env=A=1][--env=B=2 c]" ] ||
  fail "each runtime environment entry must become one --env= argument"

# select-pins: an unknown profile is refused (exit 2, naming the three), and none selects 1017.
status=0
out="$(TRELLISMX_PROFILE=bogus bash -c "source '$SHARED/select-pins.sh'" 2>&1)" || status=$?
[ "$status" = 2 ] && [[ "$out" == *"1017, 1214 or warmind"* ]] || fail "select-pins.sh must refuse an unknown profile: ($status) $out"
[ "$(env -u TRELLISMX_PROFILE bash -c "source '$SHARED/select-pins.sh' && echo \${TRELLISMX_PINS_DIR##*/}")" = ds41-trellismx ] ||
  fail "select-pins.sh without TRELLISMX_PROFILE must select the 1017 pins"

# --- the seed: what it clones from, and what it removes ------------------------------------
contains "$SEED" 'zfs clone -o mountpoint=legacy -o compression=off -o recordsize=16K -o primarycache=all'
seed_tmp="$(mktemp -d)"
trap 'rm -rf "$seed_tmp"' EXIT
mkdir -p "$seed_tmp/stubs" "$seed_tmp/src/package/.cache/huggingface" "$seed_tmp/src/package/weights/tp2"
printf '#!/bin/sh\nexit 1\n' >"$seed_tmp/stubs/zfs" # no dataset exists yet
chmod +x "$seed_tmp/stubs/zfs"
pkg="$seed_tmp/src/package"
listed="$(grep -m1 -o 'weights/tp2/rank-0/group-[0-9]*\.safetensors' "$MANIFEST")" # a manifest file, kept
mkdir -p "$pkg/$(dirname "$listed")"
: >"$pkg/publisher.json"; : >"$pkg/$listed"
: >"$pkg/config.json"; : >"$pkg/LICENSE"; : >"$pkg/weights/tp2/stale-1214-only.safetensors"; : >"$pkg/.cache/huggingface/x.metadata"
sibling_marker="$(bash -c "source '$SIBLING/pins.sh' && echo \$TRELLISMX_REPO@\$TRELLISMX_REVISION")"
seed() { status=0; out="$(PATH="$seed_tmp/stubs:$PATH" SOURCE_ROOT="$seed_tmp/src" bash "$SEED" "$@" 2>&1)" || status=$?; }
echo "local-inference-lab/another@0000000000000000000000000000000000000000" >"$pkg/.download-complete"
seed --plan
[ "$status" = 1 ] && [[ "$out" == *"is not the verified 1214 TrellisMX package ($sibling_marker)"* ]] ||
  fail "the seed must refuse a package that is not the 1214 one its pins name: ($status) $out"
echo "$sibling_marker" >"$pkg/.download-complete"
seed --plan
[ "$status" = 0 ] || fail "the seed plan failed: $out"
[ "$(grep -E '^ +package/' <<<"$out" | sed 's/^ *//' | LC_ALL=C sort | paste -sd' ')" = \
  "package/LICENSE package/config.json package/weights/tp2/stale-1214-only.safetensors" ] ||
  fail "the seed must remove exactly the files outside the manifest (never .cache or a manifest file): $out"

# --- declared, catalogued, documented ---------------------------------------------------
contains "$DISKS" '"models/ds41/warmind-1214" = {'
contains "$DISKS" 'mountpoint = "/models/ds41/warmind-1214";'
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
contains "$INDEX" "$SERVED"
contains "$INDEX" 'ds41-1214-warmind-contract.sh'

echo "PASS: ds41-1214-warmind contract"
