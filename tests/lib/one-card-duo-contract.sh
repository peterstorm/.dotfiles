# shellcheck shell=bash
# The static contract of a one-card DUO Flare profile (nano, glimmer), sourced by its
# tests/<label>-contract.sh. Without Docker, a GPU or the network it proves that the pins agree with
# their checked-in manifest (digest, census, closure: the one-card deployment and its weights only);
# that trust and runtime are the WARMIND-1214 DUO's (jcartu-duo-pins.sh, not overridden); that it
# serves on GPU 0 alone, counted in PCI order, without tables or server-wide steering, with KV for
# every slot at Pi's context cap; that the names agree with switch-primary.sh, warmind-duo-proxy and Pi's
# catalog; that the wrappers select these pins through the shared scripts; that ComfyUI may start
# beside it and beside no two-card profile; and that it is catalogued and documented.
#
# The test that sources it sets what it restates of the pins, so that a re-pin edits both files:
#   PRIMARY       the stock primary, also the TRELLISMX_PROFILE (nano)
#   NAME          the model in messages (Nano)
#   VENDOR        its directory under scripts/inference/ (mistral)
#   LABEL         the profile label: directory, script and test names (nemochonk-nano-duo)
#   REPO REVISION CORE_SHA256 CONTAINER SERVED ALIAS
#   KV_TOKENS     the KV pool at 16 slots
#   RUNBOOK_NAME
# shellcheck disable=SC2016,SC2153,SC2154

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIR="$ROOT/scripts/inference/$VENDOR/$LABEL"
SHARED="$ROOT/scripts/inference/deepseek/ds41-trellismx"
PINS="$DIR/pins.sh"
MANIFEST="$DIR/package.manifest"
RUN="$DIR/run-$LABEL.sh"
SWITCH="$DIR/switch-$LABEL.sh"
DOWNLOAD="$DIR/download-$LABEL.sh"
CATALOG="$ROOT/scripts/inference/shared/inference-profile-catalog.sh"
SWITCH_PRIMARY="$ROOT/scripts/inference/switch-primary.sh"
PROXY_NIX="$ROOT/machines/desktop/warmind-duo-proxy.nix"
COMFYUI_NIX="$ROOT/machines/desktop/comfyui.nix"
PI_MODELS="$ROOT/pi/models.json"
INDEX="$ROOT/scripts/inference/INDEX.md"
RUNBOOK="$ROOT/scripts/inference/runbooks/$RUNBOOK_NAME"
# The profiles that keep to GPU 0, which ComfyUI may run beside.
ONE_CARD_CONTAINERS="nemochonk-nano-duo-tp1 muse-glimmer-duo-tp1"

fail() { echo "FAIL: $*" >&2; exit 1; }
contains() { grep -Fq -- "$2" "$1" || fail "${1#"$ROOT"/} is missing: $2"; }

for script in "$RUN" "$SWITCH" "$DOWNLOAD"; do
  [ -x "$script" ] || fail "${script#"$ROOT"/} is not executable"
  bash -n "$script" || fail "${script#"$ROOT"/} does not parse"
done

# --- trust and runtime: the WARMIND-1214 DUO's ---------------------------------------------
shared_pins() {
  bash -c "source '$1'; printf '%s\n' \"\$TRELLISMX_PUBLISHER\" \"\$TRELLISMX_SIGNING_PUBLIC_KEY\" \"\$TRELLISMX_SIGNING_KEY_FINGERPRINT\" \
    \"\$TRELLISMX_PUBLISHER_KEYS_SHA256\" \"\$TRELLISMX_IMAGE\" \"\$TRELLISMX_FLARE_IMAGE\" \"\$TRELLISMX_FLARE_VERSION\" \"\$TRELLISMX_FLARE_REVISION\" \
    \"\$TRELLISMX_DOCKERFILE\" \"\$TRELLISMX_FLARE_BINARY_URL\" \"\$TRELLISMX_FLARE_BINARY_SHA256\""
}
[ "$(shared_pins "$PINS")" = "$(shared_pins "$ROOT/scripts/inference/deepseek/ds41-1214-duo/pins.sh")" ] \
  || fail "$NAME's publisher key or runtime differs from the WARMIND-1214 DUO's (one image serves both)"

# --- the pins agree with the manifest --------------------------------------------------------
# shellcheck source=/dev/null
source "$PINS"
[ "$TRELLISMX_REPO" = "$REPO" ] && [ "$TRELLISMX_REVISION" = "$REVISION" ] || fail "pins.sh repo/revision changed"
[ "$TRELLISMX_CONTAINER" = "$CONTAINER" ] && [ "$TRELLISMX_SERVED" = "$SERVED" ] || fail "pins.sh container/served id changed"
[ "$TRELLISMX_CORE_SHA256" = "$CORE_SHA256" ] || fail "pins.sh core changed"
[ "$(sha256sum "$MANIFEST" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] || fail "package.manifest does not match TRELLISMX_MANIFEST_SHA256"
[ "$(trellismx_manifest_census <"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ] || fail "package.manifest census differs from pins.sh"
[ "$(cut -d' ' -f3 "$MANIFEST" | sort -u | wc -l)" = "$TRELLISMX_FILES" ] || fail "package.manifest names a path twice"
# No -q in a negated pipe: grep would stop at the first match, and cut's SIGPIPE would pass the check.
! cut -d' ' -f3 "$MANIFEST" | grep -E '^/|(^|/)\.\.(/|$)' || fail "package.manifest has an absolute or escaping path"
while read -r _sha _size path; do
  trellismx_in_closure "$path" || fail "package.manifest's $path is outside TRELLISMX_CLOSURE_PATTERNS"
done <"$MANIFEST"
grep -Eq " deployments/$TRELLISMX_DEPLOYMENT/" "$MANIFEST" || fail "manifest lacks the served deployment"
! grep -E ' (deployments/gb202-tp2|weights/tp2)' "$MANIFEST" || fail "package.manifest holds the two-card deployment's files"
grep -Eq "^$TRELLISMX_CORE_SHA256 [1-9][0-9]* model\.safetensors$" "$MANIFEST" || fail "the core is not the manifest's model.safetensors"
grep -Eq "^$TRELLISMX_PUBLISHER_KEYS_SHA256 [1-9][0-9]* publisher\.json$" "$MANIFEST" || fail "the publisher profile is not the manifest's publisher.json"

# --- serving: one card, stock by default ----------------------------------------------------
[ "$TRELLISMX_DEPLOYMENT" = gb202-tp1 ] && [ "$TRELLISMX_GPUS" = 0 ] || fail "$NAME serves gb202-tp1 on GPU 0: GPU 1 is ComfyUI's"
[ "$(trellismx_tp_width "$TRELLISMX_GPUS")" = 1 ] || fail "a tp1 deployment runs on one card"
# CUDA orders cards by speed unless told otherwise; GPU 0 must be nvidia-smi's GPU 0.
[[ " ${TRELLISMX_RUNTIME_ENV[*]} " == *" CUDA_DEVICE_ORDER=PCI_BUS_ID "* ]] || fail "GPU 0 must be counted in PCI order"
[ "$TRELLISMX_DEFAULT_TABLES" = none ] && [ -z "$(trellismx_embedding_table_args none "$(trellismx_default_row_cache none)")" ] \
  || fail "$NAME has no Engram tables and must pass no table argument"
[ "$TRELLISMX_CORE_SLOTS" = 16 ] && [ "$TRELLISMX_DEFAULT_CONCURRENCY" = 16 ] || fail "$NAME is captured for 16 slots and serves 16"
for id in "$SERVED" "$ALIAS"; do
  context_cap="$(jq --arg id "$id" '[.providers[].models[] | select(.id == $id) | .contextWindow] | if length == 1 then .[0] else error("not offered once") end' "$PI_MODELS")" \
    || fail "pi/models.json must offer $id exactly once"
  ((TRELLISMX_DEFAULT_CONCURRENCY * context_cap <= KV_TOKENS)) || fail "$TRELLISMX_DEFAULT_CONCURRENCY slots at Pi's $context_cap tokens do not fit $KV_TOKENS KV tokens"
done
# :8000 is stock: a server-wide steering default would make every client WARMIND.
[[ " ${TRELLISMX_CARD_ARGS[*]} " != *core-parameter* ]] || fail "$NAME must not set a server-wide --core-parameter (stock on :8000)"

# --- ComfyUI beside it ------------------------------------------------------------------------
# The isolated ComfyUI refuses to start while a container of these names runs. The one-card
# models leave it its card; every other profile that can hold GPU 1 must match.
guard="$(sed -nE "s/.*grep -Eq '(\^\([^']*\))' .*/\1/p" "$COMFYUI_NIX")"
[ "$(wc -l <<<"$guard")" = 1 ] && [ -n "$guard" ] || fail "comfyui.nix has no single GPU ownership guard to check"
# shellcheck source=scripts/inference/shared/inference-profile-catalog.sh
source "$CATALOG"
for name in "${INFERENCE_PROFILE_CONTAINERS[@]}"; do
  if [[ " $ONE_CARD_CONTAINERS " == *" $name "* ]]; then
    ! grep -Eq "$guard" <<<"$name" || fail "the ComfyUI guard refuses to start beside $name, which leaves GPU 1 free"
  else
    grep -Eq "$guard" <<<"$name" || fail "the ComfyUI guard would start ComfyUI on top of $name"
  fi
done

# --- the names agree with the switch, the proxy and Pi ----------------------------------------
bash -c "source '$SWITCH_PRIMARY'; [ \"\$(container_of_primary $PRIMARY)\" = '$CONTAINER' ] && [ \"\$(served_of_primary $PRIMARY)\" = '$SERVED' ] \
  && [ \"\$(served_of_primary $PRIMARY-warmind)\" = '$ALIAS' ] && [ \"\$${PRIMARY^^}_SWITCH\" = '$SWITCH' ]" \
  || fail "switch-primary.sh's $NAME container, ids or switch differ from the pins"
contains "$PROXY_NIX" "\"--model $SERVED=$ALIAS\""
jq -e --arg served "$SERVED" --arg alias "$ALIAS" '
  ([.providers["desktop-vllm"].models[].id] | index($served)) != null
  and ([.providers["desktop-warmind"].models[].id] | index($alias)) != null
' "$PI_MODELS" >/dev/null || fail "pi/models.json must offer $SERVED on desktop-vllm and $ALIAS on desktop-warmind"
# Mistral and Meta take reasoning_effort itself, not DeepSeek's thinking field.
jq -e --arg served "$SERVED" --arg alias "$ALIAS" '
  [.providers[].models[] | select(.id == $served or .id == $alias)]
  | length == 2 and all(.compat.supportsReasoningEffort == true and (.compat | has("thinkingFormat") | not)
      and .input == ["text", "image"])
' "$PI_MODELS" >/dev/null || fail "Pi must send $NAME reasoning_effort, no DeepSeek thinking field, and images"

# --- the wrappers select these pins through the shared scripts ---------------------------------
for pair in "$RUN run" "$SWITCH switch" "$DOWNLOAD download"; do
  contains "${pair% *}" "export TRELLISMX_PROFILE=$PRIMARY"
  contains "${pair% *}" "/../../deepseek/ds41-trellismx/${pair##* }-ds41-trellismx.sh\" \"\$@\""
done
[ "$(TRELLISMX_PROFILE="$PRIMARY" bash -c "source '$SHARED/select-pins.sh' && echo \$TRELLISMX_CONTAINER \$TRELLISMX_REPO \${TRELLISMX_PINS_DIR##*/}")" \
  = "$CONTAINER $REPO $LABEL" ] || fail "select-pins.sh does not select the $NAME pins and manifest"

# --- catalogued, documented ----------------------------------------------------------------------
[ "$(grep -cx "  $CONTAINER" "$CATALOG")" = 1 ] || fail "the catalog must list $CONTAINER exactly once"
[ -f "$RUNBOOK" ] || fail "runbook missing: ${RUNBOOK#"$ROOT"/}"
for needle in "$REVISION" "$SERVED" "$ALIAS" "$CONTAINER" "download-$LABEL.sh" "switch-primary.sh $PRIMARY"; do
  contains "$RUNBOOK" "$needle"
done
contains "$PINS" "$RUNBOOK_NAME"
contains "$INDEX" "$RUNBOOK_NAME"
contains "$INDEX" "$SERVED"
contains "$INDEX" "$LABEL-contract.sh"

echo "PASS: $LABEL contract"
