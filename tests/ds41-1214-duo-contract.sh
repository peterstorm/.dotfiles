#!/usr/bin/env bash
# Static contract for the WARMIND-1214 PAIR8K 2.60 bpw DUO (v4.0) Flare profile
# (scripts/inference/deepseek/ds41-1214-duo/). Without Docker, a GPU or the network it proves that
# the DUO pins agree with their checked-in manifest (digest, census, closure: the one
# deployment, the core and publisher files, both ranks' weights, the Engram tables, which are the
# 2.35 package's byte for byte); that the trust pins are jcartu's key (fingerprint = sha256 of the key); that the
# runtime is Local Inference Lab's pinned image with the pinned Flare 0.7.9 release binary
# (Dockerfile.flare-binary checks its sha256 and version); that the serving pins are the card's
# resident command as Flare 0.7.9 takes it (gb202-tp2-dcp2, 8 of 16 slots, MTP 7) with no server-wide steering
# (stock on :8000); that the names agree with switch-primary.sh, warmind-duo-proxy and Pi's
# catalog; that the wrappers select the DUO pins through the shared scripts; and that the
# dataset is declared and the container catalogued.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/scripts/inference/deepseek/ds41-1214-duo"
SHARED="$ROOT/scripts/inference/deepseek/ds41-trellismx"
PINS="$DIR/pins.sh"
MANIFEST="$DIR/package.manifest"
RUN="$DIR/run-ds41-1214-duo.sh"
SWITCH="$DIR/switch-ds41-1214-duo.sh"
DOWNLOAD="$DIR/download-ds41-1214-duo.sh"
DOCKERFILE="$SHARED/Dockerfile.flare-binary"
BUILD="$SHARED/build-ds41-trellismx-image.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
SWITCH_PRIMARY="$ROOT/scripts/inference/switch-primary.sh"
PROXY_NIX="$ROOT/machines/desktop/warmind-duo-proxy.nix"
DISKS="$ROOT/machines/desktop/disks.nix"
PI_MODELS="$ROOT/pi/models.json"
INDEX="$ROOT/scripts/inference/INDEX.md"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.0-TP2-FLARE-gb202"
REVISION="5589ba8d87d90997a032cf9486b7ca4df353cc61"
BASE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
FLARE_BINARY_SHA256="e6cbc172f0b5640fe3ca4b87f63093a43e59a91551f52b12be70df027c5903d4"
FLARE_REVISION="1eb3ad4557466162a463270542217440d2ac24da"
FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"
CONTAINER="ds41-1214-flash-duo-tp2"
SERVED="deepseek-v4.1-flash-1214-duo-tp2"
ALIAS="warmind-1214-duo-tp2"
DATASET_ROOT="/models/ds41/warmind-1214-duo-v4"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }

for script in "$RUN" "$SWITCH" "$DOWNLOAD"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done
bash -n "$PINS" || fail "pins.sh does not parse"

# --- the DUO pins agree with the manifest ------------------------------------------------
# shellcheck source=scripts/inference/deepseek/ds41-1214-duo/pins.sh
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
[ -z "$(grep -Eo ' deployments/[^/]+/' "$MANIFEST" | sort -u | grep -vFx " deployments/$TRELLISMX_DEPLOYMENT/")" ] \
  || fail "package.manifest holds a deployment that is not served"
grep -Eq "^$TRELLISMX_CORE_SHA256 [1-9][0-9]* model\.safetensors$" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
grep -Eq "^$TRELLISMX_PUBLISHER_KEYS_SHA256 [1-9][0-9]* publisher\.json$" "$MANIFEST" || fail "the publisher profile is not the manifest's publisher.json"
for rank in 0 1; do
  grep -Eq " deployments/$TRELLISMX_DEPLOYMENT/rank-$rank/" "$MANIFEST" || fail "manifest lacks rank $rank of the served deployment"
  [ "$(grep -Ec " weights/tp2/rank-$rank/(layer-[0-9]{3}|misc)\.safetensors$" "$MANIFEST")" = 41 ] || fail "manifest lacks some of rank $rank's 40 layers and misc"
done
# The Engram tables are the 2.35 package's, byte for byte: what let them be cloned, not downloaded.
engram_hashes() { grep -E '/engram-[^/]*(weights|scales)\.safetensors$' "$1" | cut -d' ' -f1,2 | sort; }
[ "$(engram_hashes "$MANIFEST" | wc -l)" = 8 ] || fail "manifest lacks the 8 Engram table files"
[ "$(engram_hashes "$MANIFEST")" = "$(engram_hashes "$ROOT/scripts/inference/deepseek/ds41-1214-trellismx/package.manifest")" ] \
  || fail "the Engram tables differ from the 1214 TrellisMX package's"

# --- trust: jcartu's key -------------------------------------------------------------------
[ "$TRELLISMX_PUBLISHER" = jcartu ] && [ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" = "$FINGERPRINT" ] || fail "the trust pins are not jcartu's"
# shellcheck disable=SC2001 # pairing every two hex digits is beyond ${var//}
key_escapes="$(sed 's/../\\x&/g' <<<"$TRELLISMX_SIGNING_PUBLIC_KEY")"
# shellcheck disable=SC2059 # the escapes are the format, by design
[ "$(printf "$key_escapes" | sha256sum | cut -d' ' -f1)" = "$TRELLISMX_SIGNING_KEY_FINGERPRINT" ] \
  || fail "TRELLISMX_SIGNING_KEY_FINGERPRINT is not the sha256 of TRELLISMX_SIGNING_PUBLIC_KEY"

# --- the runtime: LIL's base image + the pinned Flare 0.7.9 release binary -----------------
[ "$TRELLISMX_FLARE_IMAGE" = "$BASE_IMAGE" ] || fail "the base image changed"
[ "$TRELLISMX_FLARE_VERSION" = 0.7.9 ] && [ "$TRELLISMX_FLARE_REVISION" = "$FLARE_REVISION" ] || fail "the DUO core needs Flare 0.7.9 at $FLARE_REVISION"
[ "$TRELLISMX_DOCKERFILE" = Dockerfile.flare-binary ] || fail "the DUO runtime is built with Dockerfile.flare-binary"
[ "$TRELLISMX_FLARE_BINARY_SHA256" = "$FLARE_BINARY_SHA256" ] || fail "the Flare binary's sha256 changed"
[ "$TRELLISMX_FLARE_BINARY_URL" = "https://github.com/NVIDIA/hyperflare-inference/releases/download/v$TRELLISMX_FLARE_VERSION/flare-linux-amd64.tgz" ] \
  || fail "the Flare binary must be NVIDIA/hyperflare-inference's v$TRELLISMX_FLARE_VERSION release"
[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:flare-0.7.9-${BASE_IMAGE: -64:12}" ] || fail "the image tag must name Flare 0.7.9 and its base digest"
[ "${TRELLISMX_RUNTIME_ENV[*]}" = CUDA_DEVICE_MAX_CONNECTIONS=32 ] || fail "the card's CUDA_DEVICE_MAX_CONNECTIONS=32 is missing"
contains "$DOCKERFILE" 'sha256sum -c -'
contains "$DOCKERFILE" 'test "$(/usr/local/bin/flare --version)" = "flare ${FLARE_VERSION}"'
contains "$DOCKERFILE" 'org.opencontainers.image.version="${FLARE_VERSION}"'
contains "$DOCKERFILE" 'org.opencontainers.image.revision="${FLARE_REVISION}"'
contains "$DOCKERFILE" 'useradd --uid 1000 --gid 1000 --home-dir /flare-home'
contains "$BUILD" '--build-arg "FLARE_BINARY_SHA256=$TRELLISMX_FLARE_BINARY_SHA256"'

# --- serving: the card's resident command, stock by default ----------------------------------
[ "$TRELLISMX_DEPLOYMENT" = gb202-tp2-dcp2 ] || fail "the DUO serves the resident gb202-tp2-dcp2 deployment"
[ "$TRELLISMX_CORE_SLOTS" = 16 ] && [ "$TRELLISMX_DEFAULT_CONCURRENCY" = 8 ] || fail "v4.0 is captured for 16 slots and serves 8"
# Every slot can hold a whole conversation at Pi's cap: the reason for 8 rather than 16.
KV_TOKENS=4485376 # the card's, at 16 slots; fewer slots leave more
context_cap="$(jq --arg id "$SERVED" '.providers["desktop-vllm"].models[] | select(.id == $id) | .contextWindow' "$PI_MODELS")"
((TRELLISMX_DEFAULT_CONCURRENCY * context_cap <= KV_TOKENS)) || fail "$TRELLISMX_DEFAULT_CONCURRENCY slots at Pi's $context_cap tokens do not fit $KV_TOKENS KV tokens"
card=" ${TRELLISMX_CARD_ARGS[*]} "
for arg in '--mtp-draft-tokens 7 ' '--kv-cache-limit memory '; do
  [[ "$card" == *" $arg"* ]] || fail "TRELLISMX_CARD_ARGS lacks the card's $arg"
done
# 0.7.9's `flare run` has no adaptive-verification option at all: the core's settings apply.
[[ "$card" != *adaptive-verification* && "$card" != *verification-token-budget* ]] \
  || fail "TRELLISMX_CARD_ARGS passes an adaptive-verification flag, which Flare 0.7.9's CLI refuses"
# :8000 is stock: a server-wide steering default would make every client WARMIND.
[[ "$card" != *core-parameter* ]] || fail "the DUO must not set a server-wide --core-parameter (stock on :8000)"
! grep -q -- '--core-parameter' "$SHARED/run-ds41-trellismx.sh" || fail "the shared launcher must not set --core-parameter"
[[ "$TRELLISMX_DEFAULT_ROOT" == "$DATASET_ROOT" ]] || fail "the DUO package root is its own dataset"

# --- the names agree with the switch, the proxy and Pi ---------------------------------------
bash -c "source '$SWITCH_PRIMARY'; [ \"\$DUO_CONTAINER\" = '$CONTAINER' ] && [ \"\$(served_of_primary duo)\" = '$SERVED' ] \
  && [ \"\$(served_of_primary duo-warmind)\" = '$ALIAS' ] && [ \"\$DUO_SWITCH\" = '$SWITCH' ]" \
  || fail "switch-primary.sh's DUO container, ids or switch differ from the pins"
contains "$PROXY_NIX" "\"--model $SERVED=$ALIAS\""
jq -e --arg served "$SERVED" --arg alias "$ALIAS" '
  ([.providers["desktop-vllm"].models[].id] | index($served)) != null
  and ([.providers["desktop-warmind"].models[].id] | index($alias)) != null
  and ([.providers["desktop-vllm"].models[].id] | index($alias)) == null
' "$PI_MODELS" >/dev/null || fail "pi/models.json must offer $SERVED on desktop-vllm and $ALIAS on desktop-warmind only"

# --- the wrappers select the DUO pins through the shared scripts ----------------------------
contains "$RUN" 'export TRELLISMX_PROFILE=duo'
contains "$RUN" '/../ds41-trellismx/run-ds41-trellismx.sh" "$@"'
contains "$SWITCH" 'export TRELLISMX_PROFILE=duo'
contains "$SWITCH" '/../ds41-trellismx/switch-ds41-trellismx.sh" "$@"'
contains "$DOWNLOAD" 'export TRELLISMX_PROFILE=duo'
contains "$DOWNLOAD" '/../ds41-trellismx/download-ds41-trellismx.sh" "$@"'
[ "$(TRELLISMX_PROFILE=duo bash -c "source '$SHARED/select-pins.sh' && echo \$TRELLISMX_CONTAINER \$TRELLISMX_REPO \${TRELLISMX_PINS_DIR##*/}")" \
  = "$CONTAINER $REPO ds41-1214-duo" ] || fail "select-pins.sh does not select the DUO pins and manifest"

# --- declared, catalogued, documented ---------------------------------------------------------
contains "$DISKS" '"models/ds41/warmind-1214-duo-v4" = {'
contains "$DISKS" "mountpoint = \"$DATASET_ROOT\";"
# The 2.65 datasets are gone: declared but absent, they would drop desktop to the emergency shell.
! grep -Eq '"models/ds41/(trellismx-1214-265|warmind-1214-duo)" = ' "$DISKS" || fail "disks.nix still declares a 2.65 dataset"
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
contains "$INDEX" 'ds41-1214-duo-contract.sh'

echo "PASS: ds41-1214-duo contract"
