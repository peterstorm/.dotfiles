#!/usr/bin/env bash
# Static contract for the DeepSeek-V4.1-Flash TrellisMX 2.35 bpw Flare test profile
# (scripts/inference/deepseek/ds41-trellismx/). Without Docker, a GPU or the network it
# proves that the package, its TP2 closure, the runtime image and the signing key are
# pinned once (pins.sh) and agree with the checked-in manifest and with each other (the
# fingerprint is the sha256 of the pinned public key; every manifest file is in the
# closure the download fetches); that the download marks a package complete only after
# hashing every file; that the image is the pinned upstream runtime by digest with uid
# 1000's home mapped and nothing copied in; that the run script selects the TP2
# deployment, keeps mDNS off, and fails closed on image, package, workstation, endpoint
# and host memory before it reserves the GPUs, passing the key as a read-only file;
# that the switch reuses the Hyperflare transaction; and that the profile is catalogued but
# no longer a primary: it was `trellis` from 2026-12-13 until 2026-12-16, when every 1017
# primary retired and 1214's package (served by these same scripts) became `deepseek`.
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
SWITCH_LIB="$ROOT/scripts/inference/shared/hyperflare-switch.sh"
WORKSTATION="$ROOT/scripts/inference/shared/hyperflare-workstation.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
SWITCH_PRIMARY="$ROOT/scripts/inference/switch-primary.sh"
PI_MODELS="$ROOT/pi/models.json"
RUNBOOK_NAME="ds41-trellismx-flare-runbook-2026-12-13.md"
RUNBOOK="$ROOT/scripts/inference/runbooks/$RUNBOOK_NAME"
INDEX="$ROOT/scripts/inference/INDEX.md"

# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="local-inference-lab/DeepSeek-V4.1-Flash-1017-TrellisMX-2.35bpw-FLARE"
REVISION="72268d7daeb4b5943e16bc135f719a4fef510662"
FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:4a43375c7258f30a1c641ca9c19c5e15cc1811b78efdae05a0657ef5b4d7d3fe"
FINGERPRINT="937c0143f6856d3ee8ad164f62e3d804bd825d7a8750d0accb9a5849f703a8c1"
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
[ "$TRELLISMX_FLARE_IMAGE" = "$FLARE_IMAGE" ] || fail "pins.sh runtime image changed"
[ "$TRELLISMX_SIGNING_KEY_FINGERPRINT" = "$FINGERPRINT" ] || fail "pins.sh signing key changed"
[ "$TRELLISMX_CONTAINER" = "$CONTAINER" ] && [ "$TRELLISMX_SERVED" = "$SERVED" ] || fail "pins.sh container/served id changed"
[ "$TRELLISMX_PUBLISHER" = local-inference-lab ] || fail "the publisher namespace must be local-inference-lab"
[ "$TRELLISMX_DEPLOYMENT" = gb202-tp2 ] || fail "the profile serves the resident TP2 deployment"
[ "$(sha256sum "$MANIFEST" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || fail "package.manifest does not match TRELLISMX_MANIFEST_SHA256"
[ "$(trellismx_manifest_census <"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || fail "package.manifest census differs from pins.sh"
[ "$(cut -d' ' -f3 "$MANIFEST" | sort -u | wc -l)" = "$TRELLISMX_FILES" ] || fail "package.manifest names a path twice"
# No -q in a negated pipe: grep would stop at the first match, and cut's SIGPIPE would pass the check.
! cut -d' ' -f3 "$MANIFEST" | grep -E '^/|(^|/)\.\.(/|$)' || fail "package.manifest has an absolute or escaping path"
while read -r _sha _size path; do
  trellismx_in_closure "$path" || fail "package.manifest's $path is outside TRELLISMX_CLOSURE_PATTERNS"
done <"$MANIFEST"
! grep -Eq ' (weights/tp1|deployments/gb202-tp[12]-pool)/' "$MANIFEST" || fail "package.manifest holds another deployment's files"
grep -Fxq "$TRELLISMX_CORE_SHA256 13522969 model.safetensors" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
grep -Fxq "$TRELLISMX_PUBLISHER_KEYS_SHA256 480 publisher.json" "$MANIFEST" || fail "the publisher profile is not the manifest's publisher.json"
for rank in 0 1; do
  for part in graphs kernels initial-state; do
    grep -Eq " deployments/gb202-tp2/rank-$rank/$part\.safetensors$" "$MANIFEST" || fail "manifest lacks rank $rank $part"
  done
  [ "$(grep -Ec " weights/tp2/rank-$rank/group-[0-9]{3}\.safetensors$" "$MANIFEST")" = 11 ] || fail "manifest lacks rank $rank's 11 weight groups"
  [ "$(grep -Ec " weights/shard-0$rank/extents-experts-seg-[0-9]{3}\.safetensors$" "$MANIFEST")" = 40 ] \
    || fail "manifest lacks shard $rank's 40 expert extents"
done
[ "$(grep -Ec ' weights/shard-0[01]/engram-[01]-(weights|scales)\.safetensors$' "$MANIFEST")" = 8 ] \
  || fail "manifest lacks the 8 Engram table files"
# The fingerprint flare asks for is the sha256 of the raw ed25519 public key.
[[ "$TRELLISMX_SIGNING_PUBLIC_KEY" =~ ^[0-9a-f]{64}$ ]] || fail "the public key is not 32 bytes of hex"
# shellcheck disable=SC2001 # pairing every two hex digits is beyond ${var//}
key_escapes="$(sed 's/../\\x&/g' <<<"$TRELLISMX_SIGNING_PUBLIC_KEY")"
# shellcheck disable=SC2059 # the escapes are the format, by design
[ "$(printf "$key_escapes" | sha256sum | cut -d' ' -f1)" = "$TRELLISMX_SIGNING_KEY_FINGERPRINT" ] \
  || fail "TRELLISMX_SIGNING_KEY_FINGERPRINT is not the sha256 of TRELLISMX_SIGNING_PUBLIC_KEY"
[[ "$TRELLISMX_FLARE_IMAGE" =~ ^ghcr\.io/local-inference-lab/flare@sha256:[0-9a-f]{64}$ ]] \
  || fail "the runtime must be Local Inference Lab's published flare image, pinned by digest"
[[ "$TRELLISMX_FLARE_REVISION" =~ ^[0-9a-f]{40}$ ]] || fail "the runtime revision must be a full commit"
[[ "$TRELLISMX_DEFAULT_ROOT" == /models/nvme2/* ]] || fail "the package must default to the NVMe (Engram tables are read while serving)"
card=" ${TRELLISMX_CARD_ARGS[*]} "
[ "$TRELLISMX_CORE_SLOTS" = 16 ] || fail "the gb202-tp2 core prepares 16 slots"
[[ "$card" != *" --max-concurrency "* ]] || fail "the slot count is the run script's MAX_CONCURRENCY, not a card pin"
for arg in '--mtp-draft-tokens 7' '--mtp-adaptive-verification ' \
  '--mtp-max-verification-token-budget 64' '--kv-cache-limit memory'; do
  [[ "$card" == *" $arg"* ]] || fail "TRELLISMX_CARD_ARGS lacks the card's $arg"
done

# --- the image -------------------------------------------------------------------
contains "$DOCKERFILE" "ARG FLARE_IMAGE=$TRELLISMX_FLARE_IMAGE"
contains "$DOCKERFILE" 'FROM ${FLARE_IMAGE}'
contains "$DOCKERFILE" 'useradd --uid 1000 --gid 1000 --home-dir /flare-home'
contains "$DOCKERFILE" 'test "$(getent passwd 1000 | cut -d: -f6)" = /flare-home'
contains "$DOCKERFILE" "$TRELLISMX_LABEL_FLARE_IMAGE=\"\${FLARE_IMAGE}\""
contains "$DOCKERFILE" 'USER 1000:1000'
contains "$DOCKERFILE" 'ENTRYPOINT ["/usr/local/bin/flare"]'
absent "$DOCKERFILE" 'COPY '
absent "$DOCKERFILE" 'ADD '
contains "$BUILD" '--build-arg "FLARE_IMAGE=$TRELLISMX_FLARE_IMAGE"'
contains "$BUILD" '- <"$SCRIPT_DIR/$TRELLISMX_DOCKERFILE"'
# 1017 (and 1214, which inherits it) build the published image as it is; only a profile that
# pins an upstream binary (duo) uses Dockerfile.flare-binary.
[ "$TRELLISMX_DOCKERFILE" = Dockerfile ] && [ -z "$TRELLISMX_FLARE_BINARY_URL$TRELLISMX_FLARE_BINARY_SHA256" ] \
  || fail "the 1017 profile builds ./Dockerfile with no binary override"
contains "$BUILD" 'trellismx_image_matches_pins "$labels"'
contains "$BUILD" '[ "$version" = "flare $TRELLISMX_FLARE_VERSION" ]'

# --- the download ----------------------------------------------------------------
contains "$DOWNLOAD" 'hf download "$TRELLISMX_REPO" --revision "$TRELLISMX_REVISION" --local-dir /pkg$INCLUDES'
contains "$DOWNLOAD" 'for pattern in "${TRELLISMX_CLOSURE_PATTERNS[@]}"; do INCLUDES+=" --include '"'"'$pattern'"'"'"; done'
contains "$DOWNLOAD" 'HF_HUB_DISABLE_XET=1'
contains "$DOWNLOAD" '--memory "$MEMORY_CAP" --memory-swap "$MEMORY_CAP"'
contains "$DOWNLOAD" 'inference_verify_checkpoint_manifest "$PKG" "$MANIFEST" || {'
contains "$DOWNLOAD" 'trellismx_space_shortfall "$free" "$present"'
contains "$DOWNLOAD" 'rm -f "${PKG:?}/.download-complete"'
before "$DOWNLOAD" 'TRELLISMX_MANIFEST_SHA256' 'docker run'
before "$DOWNLOAD" 'require_space' 'docker run'
before "$DOWNLOAD" 'inference_verify_checkpoint_manifest' '"$PKG/.download-complete.tmp"'
[ "$(grep -c '>"$PKG/\.download-complete' "$DOWNLOAD")" = 1 ] || fail "only verify_package may write the completion marker"
# Run for real on a package that fails its hashes: --verify takes an earlier run's marker away, since
# the run script trusts the marker and checks sizes only.
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
mkdir -p "$sandbox/root/package"
printf '%s\n' "$REPO@$REVISION" >"$sandbox/root/package/.download-complete"
if verify_out="$(env -u TRELLISMX_PROFILE HOME="$sandbox" TRELLISMX_ROOT="$sandbox/root" RECEIPT="$sandbox/receipt" "$DOWNLOAD" --verify 2>&1)"; then
  fail "--verify accepted an empty package"
fi
[[ "$verify_out" == *"is not marked as verified"* ]] || fail "--verify does not say the package lost its mark: $verify_out"
[ ! -e "$sandbox/root/package/.download-complete" ] || fail "a package that failed --verify kept its verified marker"
[ ! -e "$sandbox/receipt" ] || fail "a package that failed --verify got a receipt"

# --- the run script --------------------------------------------------------------
contains "$RUN" 'source "$SCRIPT_DIR/../../shared/hyperflare-workstation.sh"'
contains "$RUN" 'trellismx_image_matches_pins "$labels"'
contains "$RUN" 'grep -Fxq "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$PKG/.download-complete"'
contains "$RUN" 'trellismx_resolve_embedding_tables "${EMBEDDING_TABLES:-$TRELLISMX_DEFAULT_TABLES}"'
contains "$RUN" 'trellismx_resolve_gib ROW_CACHE "${ROW_CACHE:-$(trellismx_default_row_cache "$EMBEDDING_TABLES")}"'
[ "$TRELLISMX_DEFAULT_TABLES" = disk ] || fail "the 1017 profile reads its Engram tables from disk by default"
[ "$TRELLISMX_GPUS" = 0,1 ] || fail "the 1017 profile is TP2 across both cards"
contains "$RUN" '--gpus "$TRELLISMX_GPUS"'
contains "$RUN" 'trellismx_resolve_gib PREFIX_CACHE "${PREFIX_CACHE:-16G}"'
contains "$RUN" 'trellismx_pcie_perf_check_args "$PCIE_PERF_CHECK"'
contains "$RUN" 'PCIE_PERF_CHECK="${PCIE_PERF_CHECK:-enforce}"'
contains "$RUN" 'run /models/model.safetensors'
contains "$RUN" '--deployment "$TRELLISMX_DEPLOYMENT"'
contains "$RUN" '--no-advertise'
contains "$RUN" '"${TRELLISMX_CARD_ARGS[@]}"'
contains "$RUN" 'MAX_CONCURRENCY="$(trellismx_resolve_concurrency "${MAX_CONCURRENCY:-$TRELLISMX_DEFAULT_CONCURRENCY}")" || exit 2'
[ "$TRELLISMX_DEFAULT_CONCURRENCY" = 8 ] || fail "the TrellisMX profiles serve 8 slots by default"
contains "$RUN" '--max-concurrency "$MAX_CONCURRENCY"'
contains "$RUN" 'table_args="$(trellismx_embedding_table_args "$EMBEDDING_TABLES" "$ROW_CACHE")" || exit 2'
contains "$RUN" '${TABLE_ARGS[@]+"${TABLE_ARGS[@]}"}'
contains "$RUN" '--prefix-cache-memory "$PREFIX_CACHE"'
contains "$RUN" '--dangerously-approve-key "$TRELLISMX_SIGNING_KEY_FINGERPRINT"'
contains "$RUN" '--dangerously-accept-publisher "$TRELLISMX_PUBLISHER"'
contains "$RUN" '--publisher-keys /models/publisher.json'
contains "$RUN" '--trust-store /flare-home/trust.toml'
contains "$RUN" '--served-model-name "$TRELLISMX_SERVED"'
contains "$RUN" '--api-key-file /run/inference/api-key'
contains "$RUN" '-v "$KEYFILE:/run/inference/api-key:ro"'
contains "$RUN" '-v "$PKG:/models:ro"'
contains "$RUN" '--security-opt seccomp=unconfined'
contains "$RUN" '--restart no'
contains "$RUN" '[ "$(id -u)" = 1000 ]'
contains "$RUN" 'trellismx_host_memory_shortfall "$(awk '"'"'/^MemAvailable:/ {print $2}'"'"' /proc/meminfo)" "$PREFIX_CACHE" "$ROW_CACHE"'
absent "$RUN" '--embedding-table-storage'
absent "$RUN" '-e VLLM_API_KEY'
absent "$RUN" 'restart unless-stopped'
for label in package deployment served-model embedding-tables row-cache prefix-cache max-concurrency scheduler pcie-perf-check; do
  contains "$RUN" "ai.peterstorm.inference.$label="
done
contains "$RUN" '"$TRELLISMX_LABEL_FLARE_IMAGE=$TRELLISMX_FLARE_IMAGE"'
before "$RUN" 'IDENTITY_LABELS=(' 'if [ "$MODE" = --identity ]'
before "$RUN" '.download-complete' 'if [ "$MODE" = --identity ]'
before "$RUN" 'hyperflare_require_workstation' 'docker run -d'
before "$RUN" 'hyperflare_require_free_endpoint' 'docker run -d'
before "$RUN" 'trellismx_host_memory_shortfall' 'docker run -d'
before "$RUN" 'if [ "$MODE" = --preflight ]' 'hyperflare_require_workstation'
# ComfyUI on a card it needs refuses the preflight, which the switch runs before it stops anything.
before "$RUN" 'if [ "$MODE" = --preflight ]' 'inference_require_comfyui_off "$TRELLISMX_GPUS" || exit 1'
before "$RUN" 'inference_require_comfyui_off "$TRELLISMX_GPUS" || exit 1' 'preflight: PASS'
before "$SWITCH_LIB" '"$RUN" --preflight' 'inference_stop_container_if_present "$container"'

# --- the switch ------------------------------------------------------------------
contains "$SWITCH" 'source "$SCRIPT_DIR/../../shared/hyperflare-switch.sh"'
contains "$SWITCH" 'TARGET="$TRELLISMX_CONTAINER"'
contains "$SWITCH" 'EXPECTED_MODEL="$TRELLISMX_SERVED"'
contains "$SWITCH" 'RUN="$SCRIPT_DIR/run-ds41-trellismx.sh"'
contains "$SWITCH" 'hyperflare_switch_main'
contains "$SWITCH_LIB" 'deepseek/ds41-trellismx/switch-ds41-trellismx.sh'
contains "$WORKSTATION" 'deepseek/ds41-trellismx/run-ds41-trellismx.sh'

# --- catalogued, retired as a primary (2026-12-16) --------------------------------
# Still a catalog profile (its scripts serve 1214 too, and every switcher quiesces it), but
# switch-primary.sh no longer names its container, its served id or its switch.
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
absent "$SWITCH_PRIMARY" "\"$CONTAINER\""
absent "$SWITCH_PRIMARY" "$SERVED"
absent "$SWITCH_PRIMARY" 'deepseek/ds41-trellismx/switch-ds41-trellismx.sh'
# The deepseek primary runs this run script (through the 1214 wrapper) at its defaults with the
# PCIe check bypassed: every knob it reads is cleared, so nothing inherited changes what serves.
for knob in MAX_CONCURRENCY EMBEDDING_TABLES ROW_CACHE PREFIX_CACHE SCHEDULER TRELLISMX_ROOT; do
  contains "$RUN" "\${$knob:-"
  grep -Eq "^TRELLISMX_ENV=\\(.*-u $knob( |\$)" "$SWITCH_PRIMARY" || fail "switch-primary.sh does not clear $knob for the deepseek primary"
done
# The package is chosen from a fixed list, never a path, and the deepseek primary clears any
# inherited choice (its wrapper then sets 1214).
contains "$RUN" 'source "$SCRIPT_DIR/select-pins.sh"'
contains "$SWITCH" 'source "$SCRIPT_DIR/select-pins.sh"'
absent "$RUN" 'source "$SCRIPT_DIR/pins.sh"'
absent "$SWITCH" 'source "$SCRIPT_DIR/pins.sh"'
contains "$SWITCH_PRIMARY" '-u TRELLISMX_PROFILE PCIE_PERF_CHECK=bypass)'
[ "$(env -u TRELLISMX_PROFILE bash -c "source '$DIR/select-pins.sh' && echo \$TRELLISMX_CONTAINER")" = "$CONTAINER" ] \
  || fail "select-pins.sh without TRELLISMX_PROFILE must serve the 1017 package"
! (TRELLISMX_PROFILE=../../etc bash -c "source '$DIR/select-pins.sh'" 2>/dev/null) || fail "select-pins.sh accepted a profile outside its list"
bash "$ROOT/tests/switch-primary-unit.sh" >/dev/null || fail "switch-primary decision core failed its unit tests"
# Pi no longer offers the 1017 package's id; the deepseek primary's entry (1214) carries the
# 400K cap, text input and max thinking this one had (owner's choice, 2026-12-13).
# shellcheck source=tests/lib/pi-catalog.sh
source "$ROOT/tests/lib/pi-catalog.sh"
assert_not_in_pi_catalog "$SERVED"
jq -e '
  .providers["desktop-vllm"].models
  | map(select(.id == "deepseek-v4.1-flash-1214-trellismx-tp2"))
  | length == 1 and .[0].contextWindow == 400000 and .[0].input == ["text"]
    and .[0].defaultThinkingLevel == "max" and .[0].compat.thinkingFormat == "deepseek"
' "$PI_MODELS" >/dev/null || fail "pi/models.json does not carry the deepseek primary with its 400K cap, text input and max thinking"

# --- documentation ---------------------------------------------------------------
[ -f "$RUNBOOK" ] || fail "runbook missing: ${RUNBOOK#"$ROOT"/}"
for needle in "$REVISION" "$FINGERPRINT" "$SERVED" "$CONTAINER" "$TRELLISMX_DEPLOYMENT" \
  'download-ds41-trellismx.sh --plan' 'PCIE_PERF_CHECK=bypass switch-ds41-trellismx.sh start' \
  'EMBEDDING_TABLES' 'ROW_CACHE' '## Space' '## Quality' 'paired-task-bench'; do
  contains "$RUNBOOK" "$needle"
done
contains "$INDEX" "$RUNBOOK_NAME"
contains "$INDEX" "$SERVED"
contains "$PINS" "$RUNBOOK_NAME"
[ ! -e "$ROOT/scripts/inference/runbooks/ds41-trellismx-flare-runbook-2026-12-04.md" ] \
  || fail "the 2.25 bpw runbook is replaced, not kept beside the 2.35 one"

bash "$ROOT/tests/ds41-trellismx-unit.sh" >/dev/null || fail "tests/ds41-trellismx-unit.sh failed"
echo "PASS: ds41-trellismx contract"
