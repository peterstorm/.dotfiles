#!/usr/bin/env bash
# Static contract for the DeepSeek-V4.1-Flash TrellisMX 2.25 bpw Flare test profile
# (scripts/inference/deepseek/ds41-trellismx/). Without Docker, a GPU or the network it
# proves that the package, runner, base image and signing key are pinned once
# (pins.sh) and agree with the checked-in manifest and with each other (the
# fingerprint is the sha256 of the pinned public key); that the download marks a
# package complete only after hashing every file; that the image refuses any other
# runner and maps uid 1000's home; that the run script fails closed on image, package,
# workstation, endpoint and host memory before it reserves the GPUs, and passes the key
# as a read-only file; that the switch reuses the Hyperflare transaction; and that the
# profile is catalogued but is neither a primary nor in Pi's catalog.
# shellcheck disable=SC2016
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/scripts/inference/deepseek/ds41-trellismx"
PINS="$DIR/pins.sh"
MANIFEST="$DIR/package.manifest"
DOCKERFILE="$DIR/Dockerfile"
DOWNLOAD="$DIR/download-ds41-trellismx.sh"
BUILD="$DIR/build-ds41-trellismx-image.sh"
RUN="$DIR/run-ds41-trellismx.sh"
SWITCH="$DIR/switch-ds41-trellismx.sh"
SWITCH_LIB="$ROOT/scripts/inference/glm53/hyperflare-switch.sh"
WORKSTATION="$ROOT/scripts/inference/glm53/hyperflare-workstation.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
SWITCH_PRIMARY="$ROOT/scripts/inference/switch-primary.sh"
PI_MODELS="$ROOT/pi/models.json"
RUNBOOK="$ROOT/scripts/inference/runbooks/ds41-trellismx-flare-runbook-2026-12-04.md"
INDEX="$ROOT/scripts/inference/INDEX.md"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="brandonmusic/deepseek-v41-flash-exl3-tr3-qec-flare"
REVISION="6ce36cefa20b7f52037c908caebc6e37ed9a08bb"
RUNNER_SHA256="e79ab6a28ae442b128a110a2e8c03a2ab856144009ddb7e052a4e0a334728c73"
FINGERPRINT="c9532088cde6bc3f565383e0b5ea897ff9319090f694049ec1ce68221045870f"
CONTAINER="ds41-flash-trellismx-tp2"
SERVED="deepseek-v4.1-flash-trellismx-tp2"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }
absent() { ! grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} must not contain: $2"; }
# line_of FILE TEXT: the first line number of TEXT in FILE (fails when absent).
line_of() { local n; n="$(grep -nF -- "$2" "$1" | head -1 | cut -d: -f1)"; [ -n "$n" ] || fail "${1#"$ROOT"/} is missing: $2"; echo "$n"; }
before() { (($(line_of "$1" "$2") < $(line_of "$1" "$3"))) || fail "${1#"$ROOT"/}: '$2' must come before '$3'"; }

for script in "$DOWNLOAD" "$BUILD" "$RUN" "$SWITCH"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done
bash -n "$PINS" || fail "pins.sh does not parse"

# --- pins agree with the manifest and with each other ----------------------------
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$PINS"
[ "$TRELLISMX_REPO" = "$REPO" ] && [ "$TRELLISMX_REVISION" = "$REVISION" ] || fail "pins.sh repo/revision changed"
[ "$TRELLISMX_RUNNER_SHA256" = "$RUNNER_SHA256" ] || fail "pins.sh runner changed"
[ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" = "$FINGERPRINT" ] || fail "pins.sh signing key changed"
[ "$TRELLISMX_CONTAINER" = "$CONTAINER" ] && [ "$TRELLISMX_SERVED" = "$SERVED" ] || fail "pins.sh container/served id changed"
[ "$TRELLISMX_PUBLISHER" = brandonmusic ] || fail "the publisher namespace must be brandonmusic"
[ "$(sha256sum "$MANIFEST" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || fail "package.manifest does not match TRELLISMX_MANIFEST_SHA256"
[ "$(trellismx_manifest_census <"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || fail "package.manifest census differs from pins.sh"
[ "$(cut -d' ' -f3 "$MANIFEST" | sort -u | wc -l)" = "$TRELLISMX_FILES" ] || fail "package.manifest names a path twice"
! cut -d' ' -f3 "$MANIFEST" | grep -Eq '^/|(^|/)\.\.(/|$)' || fail "package.manifest has an absolute or escaping path"
grep -Fxq "$TRELLISMX_CORE_SHA256 13441049 model.safetensors" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
grep -Fxq "$TRELLISMX_RUNNER_SHA256 34598072 runner/flare-linux-x86_64" "$MANIFEST" || fail "the runner is not the manifest's runner"
grep -Fxq "$TRELLISMX_PUBLISHER_KEYS_SHA256 468 publisher.json" "$MANIFEST" || fail "the publisher profile is not the manifest's publisher.json"
for rank in 0 1; do
  for part in graphs kernels initial-state initial-state-globals; do
    grep -Eq " deployments/gb202-tp2/rank-$rank/$part\.safetensors$" "$MANIFEST" || fail "manifest lacks rank $rank $part"
  done
  [ "$(grep -Ec " weights/tp2/rank-$rank/layer-[0-9]{3}\.safetensors$" "$MANIFEST")" = 40 ] || fail "manifest lacks rank $rank's 40 layers"
done
[ "$(grep -Ec ' deployments/gb202-tp2/engram-[01]-shard-[01]-(weights|scales)\.safetensors$' "$MANIFEST")" = 8 ] \
  || fail "manifest lacks the 8 Engram table files"
# The fingerprint flare asks for is the sha256 of the raw ed25519 public key.
[[ "$TRELLISMX_SIGNING_PUBLIC_KEY" =~ ^[0-9a-f]{64}$ ]] || fail "the public key is not 32 bytes of hex"
# shellcheck disable=SC2001 # pairing every two hex digits is beyond ${var//}
key_escapes="$(sed 's/../\\x&/g' <<<"$TRELLISMX_SIGNING_PUBLIC_KEY")"
# shellcheck disable=SC2059 # the escapes are the format, by design
[ "$(printf "$key_escapes" | sha256sum | cut -d' ' -f1)" = "$TRELLISMX_SIGNING_KEY_FINGERPRINT" ] \
  || fail "TRELLISMX_SIGNING_KEY_FINGERPRINT is not the sha256 of TRELLISMX_SIGNING_PUBLIC_KEY"
[[ "$TRELLISMX_BASE_IMAGE" == debian:trixie-slim@sha256:* ]] || fail "the base must be Debian 13 (glibc >= 2.39), pinned by digest"
[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:runner-${RUNNER_SHA256:0:12}" ] || fail "the image tag must name the runner"
[[ "$TRELLISMX_DEFAULT_ROOT" == /models/nvme2/* ]] || fail "the package must default to the NVMe (Engram tables are read while serving)"

# --- the image -------------------------------------------------------------------
contains "$DOCKERFILE" "ARG BASE_IMAGE=$TRELLISMX_BASE_IMAGE"
contains "$DOCKERFILE" 'echo "$RUNNER_SHA256  /usr/local/bin/flare" | sha256sum -c -'
contains "$DOCKERFILE" 'test -n "$RUNNER_SHA256"'
contains "$DOCKERFILE" 'useradd --uid 1000 --gid 1000 --home-dir /flare-home'
contains "$DOCKERFILE" 'test "$(getent passwd 1000 | cut -d: -f6)" = /flare-home'
contains "$DOCKERFILE" "$TRELLISMX_LABEL_RUNNER=\"\${RUNNER_SHA256}\""
contains "$DOCKERFILE" "$TRELLISMX_LABEL_BASE=\"\${BASE_IMAGE}\""
contains "$DOCKERFILE" 'USER 1000:1000'
contains "$BUILD" '--build-arg "BASE_IMAGE=$TRELLISMX_BASE_IMAGE"'
contains "$BUILD" '--build-arg "RUNNER_SHA256=$TRELLISMX_RUNNER_SHA256"'
contains "$BUILD" 'trellismx_image_matches_pins "$labels"'
contains "$BUILD" 'grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete"'
before "$BUILD" '.download-complete' 'docker build'

# --- the download ----------------------------------------------------------------
contains "$DOWNLOAD" 'hf download "$TRELLISMX_REPO" --revision "$TRELLISMX_REVISION" --local-dir /pkg'
contains "$DOWNLOAD" 'HF_HUB_DISABLE_XET=1'
contains "$DOWNLOAD" '--memory "$MEMORY_CAP" --memory-swap "$MEMORY_CAP"'
contains "$DOWNLOAD" 'inference_verify_checkpoint_manifest "$PKG" "$MANIFEST" || return 1'
contains "$DOWNLOAD" 'trellismx_space_shortfall "$free" "$present"'
contains "$DOWNLOAD" 'rm -f "${PKG:?}/.download-complete"'
before "$DOWNLOAD" 'TRELLISMX_MANIFEST_SHA256' 'docker run'
before "$DOWNLOAD" 'require_space' 'docker run'
before "$DOWNLOAD" 'inference_verify_checkpoint_manifest' '"$PKG/.download-complete.tmp"'
[ "$(grep -c '>"$PKG/\.download-complete' "$DOWNLOAD")" = 1 ] || fail "only verify_package may write the completion marker"

# --- the run script --------------------------------------------------------------
contains "$RUN" 'source "$SCRIPT_DIR/../../glm53/hyperflare-workstation.sh"'
contains "$RUN" 'trellismx_image_matches_pins "$labels"'
contains "$RUN" 'grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete"'
contains "$RUN" 'trellismx_resolve_embedding_tables "${EMBEDDING_TABLES:-disk}"'
contains "$RUN" 'trellismx_resolve_prefix_cache "${PREFIX_CACHE:-16G}"'
contains "$RUN" 'trellismx_pcie_perf_check_args "$PCIE_PERF_CHECK"'
contains "$RUN" 'PCIE_PERF_CHECK="${PCIE_PERF_CHECK:-enforce}"'
contains "$RUN" '--dangerously-approve-key "$TRELLISMX_SIGNING_KEY_FINGERPRINT"'
contains "$RUN" '--dangerously-accept-publisher "$TRELLISMX_PUBLISHER"'
contains "$RUN" '--publisher-keys /models/publisher.json'
contains "$RUN" '--trust-store /flare-home/trust.toml'
contains "$RUN" '--served-model-name "$TRELLISMX_SERVED"'
contains "$RUN" '--embedding-table-storage "$EMBEDDING_TABLES"'
contains "$RUN" '--api-key-file /run/inference/api-key'
contains "$RUN" '-v "$KEYFILE:/run/inference/api-key:ro"'
contains "$RUN" '-v "$PKG:/models:ro"'
contains "$RUN" '--security-opt seccomp=unconfined'
contains "$RUN" '--restart no'
contains "$RUN" '[ "$(id -u)" = 1000 ]'
absent "$RUN" '--embedding-table-storage ram'
absent "$RUN" '-e VLLM_API_KEY'
absent "$RUN" 'restart unless-stopped'
for label in package served-model embedding-tables prefix-cache scheduler pcie-perf-check; do
  contains "$RUN" "ai.peterstorm.inference.$label="
done
contains "$RUN" '"$TRELLISMX_LABEL_RUNNER=$TRELLISMX_RUNNER_SHA256"'
before "$RUN" 'IDENTITY_LABELS=(' 'if [ "$MODE" = --identity ]'
before "$RUN" '.download-complete' 'if [ "$MODE" = --identity ]'
before "$RUN" 'hyperflare_require_workstation' 'docker run -d'
before "$RUN" 'hyperflare_require_free_endpoint' 'docker run -d'
before "$RUN" 'trellismx_host_memory_shortfall' 'docker run -d'
before "$RUN" 'if [ "$MODE" = --preflight ]' 'hyperflare_require_workstation'

# --- the switch ------------------------------------------------------------------
contains "$SWITCH" 'source "$SCRIPT_DIR/../../glm53/hyperflare-switch.sh"'
contains "$SWITCH" 'TARGET="$TRELLISMX_CONTAINER"'
contains "$SWITCH" 'EXPECTED_MODEL="$TRELLISMX_SERVED"'
contains "$SWITCH" 'RUN="$SCRIPT_DIR/run-ds41-trellismx.sh"'
contains "$SWITCH" 'hyperflare_switch_main'
contains "$SWITCH_LIB" 'deepseek/ds41-trellismx/switch-ds41-trellismx.sh'
contains "$WORKSTATION" 'deepseek/ds41-trellismx/run-ds41-trellismx.sh'

# --- catalogued, but a test profile ----------------------------------------------
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
absent "$SWITCH_PRIMARY" "$CONTAINER"
absent "$SWITCH_PRIMARY" "$SERVED"
absent "$PI_MODELS" "$SERVED"

# --- documentation ---------------------------------------------------------------
[ -f "$RUNBOOK" ] || fail "runbook missing: ${RUNBOOK#"$ROOT"/}"
for needle in "$REVISION" "$FINGERPRINT" "$SERVED" "$CONTAINER" 'download-ds41-trellismx.sh --plan' \
  'PCIE_PERF_CHECK=bypass switch-ds41-trellismx.sh start' 'EMBEDDING_TABLES' '## Space'; do
  contains "$RUNBOOK" "$needle"
done
contains "$INDEX" 'ds41-trellismx-flare-runbook-2026-12-04.md'
contains "$INDEX" "$SERVED"
contains "$PINS" 'ds41-trellismx-flare-runbook-2026-12-04.md'

bash "$ROOT/tests/ds41-trellismx-unit.sh" >/dev/null || fail "tests/ds41-trellismx-unit.sh failed"
echo "PASS: ds41-trellismx contract"
