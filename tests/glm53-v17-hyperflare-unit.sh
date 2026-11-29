#!/usr/bin/env bash
# Unit test for the pure functions in scripts/inference/glm53/glm53-v17-hyperflare/pins.sh:
# the image-label check, the prefill modes, the export-log and receipt parsers.
# Sourcing defines values and functions only; nothing here touches Docker or a GPU.
# shellcheck disable=SC2034,SC2016 # out/status are read inside check's eval strings
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/glm53/glm53-v17-hyperflare/pins.sh
source "$ROOT/scripts/inference/glm53/glm53-v17-hyperflare/pins.sh"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

HFI="$V17_HYPERFLARE_INFERENCE_COMMIT" HFR="$V17_RECIPES_COMMIT" FI="$V17_FLASHINFER_COMMIT"
RP="$V17_RECIPES_PATCHES_DIGEST"
OTHER="0123456789abcdef0123456789abcdef01234567"
OTHER_DIGEST="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

# --- image labels ----------------------------------------------------------------
check "the pinned labels match" 'v17_image_matches_pins "$HFI $HFR $FI $RP" >/dev/null'
check "a match prints nothing" '[ -z "$(v17_image_matches_pins "$HFI $HFR $FI $RP")" ]'
for slot in 1 2 3 4; do
  set -- "$HFI" "$HFR" "$FI" "$RP"
  labels=("$@"); labels[slot - 1]="$OTHER"
  check "a different value in slot $slot is refused" '! v17_image_matches_pins "${labels[*]}" >/dev/null'
  labels[slot - 1]=""
  check "a missing label in slot $slot is refused" '! v17_image_matches_pins "${labels[*]}" >/dev/null'
done
out="$(v17_image_matches_pins "$HFI $OTHER $FI $RP")" || true
check "a mismatch names the source and both commits" '[[ "$out" == "hyperflare-recipes $OTHER, expected $HFR" ]]'
out="$(v17_image_matches_pins "$HFI $HFR $FI $OTHER_DIGEST")" || true
check "a patch-set mismatch names both digests" '[[ "$out" == "recipes patches $OTHER_DIGEST, expected $RP" ]]'
out="$(v17_image_matches_pins "$HFI $HFR $FI")" || true
check "an image built before the patch set is refused by name" '[[ "$out" == "recipes patches <none>, expected $RP" ]]'
out="$(v17_image_matches_pins "")" || true
check "an unlabelled image names the first missing source" '[[ "$out" == "hyperflare-inference <none>, expected $HFI" ]]'
check "trailing label text is refused" '! v17_image_matches_pins "$HFI $HFR $FI $RP extra" >/dev/null'
check "the inspect format names the four label keys in order" \
  '[ "$(v17_image_labels_format)" = "{{index .Config.Labels \"$V17_LABEL_HFI\"}} {{index .Config.Labels \"$V17_LABEL_HFR\"}} {{index .Config.Labels \"$V17_LABEL_FI\"}} {{index .Config.Labels \"$V17_LABEL_RP\"}}" ]'
check "the image tag names all three sources and the patch set" \
  '[[ "$V17_IMAGE" == *"hfi${HFI:0:8}"*"hfr${HFR:0:8}"*"fi${FI:0:8}"*"rp${RP:0:8}"* ]]'
for pin in "$HFI" "$HFR" "$FI"; do
  check "pin $pin is a full commit id" '[[ "$pin" =~ ^[0-9a-f]{40}$ ]]'
done
check "the patch-set pin is a sha256" '[[ "$RP" =~ ^[0-9a-f]{64}$ ]]'

# --- patch-set digest ------------------------------------------------------------
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/two" "$tmp/empty" "$tmp/other"
printf 'second\n' >"$tmp/two/0002-b.patch"
printf 'first\n' >"$tmp/two/0001-a.patch"
printf 'not a patch\n' >"$tmp/two/README"
check "the digest is over the patches' bytes in name order" \
  '[ "$(v17_patches_digest "$tmp/two")" = "$(printf "first\nsecond\n" | sha256sum | cut -d" " -f1)" ]'
check "the digest ignores files that are not patches" \
  '[ "$(v17_patches_digest "$tmp/two")" = "$(cat "$tmp/two/0001-a.patch" "$tmp/two/0002-b.patch" | sha256sum | cut -d" " -f1)" ]'
check "a directory without patches has no digest" '! v17_patches_digest "$tmp/empty" >/dev/null 2>&1'
check "a missing directory has no digest" '! v17_patches_digest "$tmp/absent" >/dev/null 2>&1'
printf 'first\n' >"$tmp/other/0001-a.patch"; printf 'changed\n' >"$tmp/other/0002-b.patch"
check "changing a patch changes the digest" '[ "$(v17_patches_digest "$tmp/two")" != "$(v17_patches_digest "$tmp/other")" ]'
check "the profile's own patch set matches its pin" '[ "$(v17_patches_digest "$V17_RECIPES_PATCHES_DIR")" = "$RP" ]'

# --- embedding placement ---------------------------------------------------------
check "the placements are host and device" '[ "${V17_EMBEDDINGS[*]}" = "host device" ]'
check "host adds --host-embedding" '[ "$(v17_embedding_flags host)" = "--host-embedding" ]'
check "device adds no flags" '[ -z "$(v17_embedding_flags device)" ]'
for bogus in "" HOST cpu "host " ../host; do
  check "unknown placement '$bogus' has no flags" '! v17_embedding_flags "$bogus" >/dev/null 2>&1'
  status=0; out="$(v17_resolve_embedding "$bogus" 2>&1 >/dev/null)" || status=$?
  check "resolve refuses placement '$bogus' with status 2" '[ "$status" = 2 ]'
  check "resolve names the known placements for '$bogus'" '[[ "$out" == *"known: host device"* ]]'
done
for placement in "${V17_EMBEDDINGS[@]}"; do
  check "resolve returns known placement $placement" '[ "$(v17_resolve_embedding "$placement")" = "$placement" ]'
done

# --- prefill modes ----------------------------------------------------------------
check "the modes are rowshard, pipelined and baseline" '[ "${V17_PREFILL_MODES[*]}" = "rowshard pipelined baseline" ]'
check "rowshard exports 12288-token chunks" '[ "$(v17_prefill_chunk rowshard)" = 12288 ]'
check "pipelined exports 8192-token chunks" '[ "$(v17_prefill_chunk pipelined)" = 8192 ]'
check "baseline exports upstream's 4096-token chunks" '[ "$(v17_prefill_chunk baseline)" = 4096 ]'
check "rowshard adds both row-shard flags and the row-sharded headroom (patch 0002)" \
  '[ "$(v17_prefill_flags rowshard | paste -sd" ")" = "--row-shard-prefill --row-shard-attention --row-shard-headroom" ]'
# The capacity each mode exports at by default ("VISION CONC"): rowshard is the one
# that fits TP2 only text-only at four slots (2026-11-29).
check "rowshard defaults to text-only, four slots" '[ "$(v17_prefill_capacity rowshard)" = "0 4" ]'
check "pipelined defaults to images, eight slots" '[ "$(v17_prefill_capacity pipelined)" = "1 8" ]'
check "baseline defaults to images, eight slots" '[ "$(v17_prefill_capacity baseline)" = "1 8" ]'
for mode in "${V17_PREFILL_MODES[@]}"; do
  check "mode $mode's capacity is a vision bit and a positive slot count" \
    '[[ "$(v17_prefill_capacity "$mode")" =~ ^[01]\ [1-9][0-9]*$ ]]'
done
check "pipelined adds only --row-shard-prefill" '[ "$(v17_prefill_flags pipelined | paste -sd" ")" = "--row-shard-prefill" ]'
check "baseline adds no flags" '[ -z "$(v17_prefill_flags baseline)" ]'
# glm53/stack.py _prefill_pipelined: a graph pipelines when it has >= 2048 tokens
# split into two halves of whole 128-row tiles per rank (tokens % (2*128*TP) == 0).
check "pipelined chunks reach the pipelined prefill minimum" '(( $(v17_prefill_chunk pipelined) >= V17_PIPELINED_PREFILL_MIN_TOKENS ))'
check "the pipelined minimum is stack.py's 2048" '[ "$V17_PIPELINED_PREFILL_MIN_TOKENS" = 2048 ]'
check "pipelined chunks split into TP2 halves of whole tiles" '(( $(v17_prefill_chunk pipelined) % (2 * 128 * 2) == 0 ))'
check "pipelined chunks stay below row-sharded attention, so it never engages" \
  '(( $(v17_prefill_chunk pipelined) < V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE ))'
check "rowshard chunks reach PR #55's PCIe row-sharded attention threshold" '(( $(v17_prefill_chunk rowshard) >= V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE ))'
check "the PCIe threshold is PR #55's 12288" '[ "$V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE" = 12288 ]'
check "rowshard chunks fit the quarter-MLP prefill shape at TP2" '(( $(v17_prefill_chunk rowshard) % (4 * 128 * 2) == 0 ))'
for bogus in "" ROWSHARD row-shard v16 "rowshard " ../rowshard; do
  check "unknown mode '$bogus' has no chunk" '! v17_prefill_chunk "$bogus" >/dev/null 2>&1'
  check "unknown mode '$bogus' has no flags" '! v17_prefill_flags "$bogus" >/dev/null 2>&1'
  check "unknown mode '$bogus' has no capacity" '! v17_prefill_capacity "$bogus" >/dev/null 2>&1'
  status=0; out="$(v17_resolve_prefill "$bogus" 2>&1 >/dev/null)" || status=$?
  check "resolve refuses '$bogus' with status 2" '[ "$status" = 2 ]'
  check "resolve names the known modes for '$bogus'" '[[ "$out" == *"known: rowshard pipelined baseline"* ]]'
done
for mode in "${V17_PREFILL_MODES[@]}"; do
  check "resolve returns known mode $mode" '[ "$(v17_resolve_prefill "$mode")" = "$mode" ]'
done

# --- variants --------------------------------------------------------------------
check "the variants are v16's two Hyperflare checkpoints" '[ "${V17_VARIANTS[*]}" = "v16 uncensored" ]'
for variant in "${V17_VARIANTS[@]}"; do
  check "resolve returns known variant $variant" '[ "$(v17_resolve_variant "$variant")" = "$variant" ]'
  check "variant $variant has a checkpoint directory" 'hyperflare_variant_model "$variant" >/dev/null'
  check "variant $variant's container is in the export driver's scope" \
    '[[ "$(v17_variant_container "$variant")" == glm53-flash-hyperflare-tp2-v17* ]]'
  check "variant $variant's served id is v17's" '[[ "$(v17_variant_served "$variant")" == glm-5.3-flash-hyperflare-tp2-v17* ]]'
  for mode in "${V17_PREFILL_MODES[@]}"; do
    check "variant $variant in $mode names its profile" '[ "$(v17_profile "$variant" "$mode")" = "$variant-$mode" ]'
  done
done
check "v16 keeps the plain container" '[ "$(v17_variant_container v16)" = glm53-flash-hyperflare-tp2-v17 ]'
check "v16 keeps the plain served id" '[ "$(v17_variant_served v16)" = glm-5.3-flash-hyperflare-tp2-v17 ]'
check "uncensored gets its own container" '[ "$(v17_variant_container uncensored)" = glm53-flash-hyperflare-tp2-v17-uncensored ]'
check "uncensored gets its own served id" '[ "$(v17_variant_served uncensored)" = glm-5.3-flash-hyperflare-tp2-v17-uncensored ]'
check "the two variants never share a container" '[ "$(v17_variant_container v16)" != "$(v17_variant_container uncensored)" ]'
check "the two variants never share a checkpoint" '[ "$(hyperflare_variant_model v16)" != "$(hyperflare_variant_model uncensored)" ]'
check "only the built variant carries a build receipt" \
  '! hyperflare_variant_build_receipt v16 >/dev/null && [ "$(hyperflare_variant_build_receipt uncensored)" = convert-receipt.json ]'
for bogus in "" V16 v17 cyber-hybrid "uncensored " ../v16; do
  status=0; out="$(v17_resolve_variant "$bogus" 2>&1 >/dev/null)" || status=$?
  check "resolve refuses variant '$bogus' with status 2" '[ "$status" = 2 ]'
  check "resolve names the known variants for '$bogus'" '[[ "$out" == *"known: v16 uncensored"* ]]'
  check "unknown variant '$bogus' has no container" '! v17_variant_container "$bogus" >/dev/null 2>&1'
  check "unknown variant '$bogus' has no served id" '! v17_variant_served "$bogus" >/dev/null 2>&1'
  check "unknown variant '$bogus' has no profile" '! v17_profile "$bogus" rowshard >/dev/null 2>&1'
done
check "an unknown mode has no profile" '! v17_profile v16 ROWSHARD >/dev/null 2>&1'

# --- export log ------------------------------------------------------------------
log=$'Graph catalog: 56 graphs\nExported cache entry: /flare-home/.cache/flare/cores/models/glm53-fp4-local/gb202-tp2-202611281200'
check "the entry is read from the export log" \
  '[ "$(v17_entry_from_export_log glm53-fp4-local <<<"$log")" = /flare-home/.cache/flare/cores/models/glm53-fp4-local/gb202-tp2-202611281200 ]'
two=$'Exported cache entry: /flare-home/c/glm53-fp4-local/old\nnoise\nExported cache entry: /flare-home/c/glm53-fp4-local/new/'
check "the last entry wins and a trailing slash is dropped" \
  '[ "$(v17_entry_from_export_log glm53-fp4-local <<<"$two")" = /flare-home/c/glm53-fp4-local/new ]'
check "a log without an entry line fails" '! v17_entry_from_export_log glm53-fp4-local <<<"Graph catalog: 56 graphs" >/dev/null'
check "an entry for another model fails" \
  '! v17_entry_from_export_log glm53-fp4-local <<<"Exported cache entry: /flare-home/c/glm53-uncensored/v1" >/dev/null'
check "a version with a path separator fails" \
  '! v17_entry_from_export_log glm53-fp4-local <<<"Exported cache entry: /flare-home/c/glm53-fp4-local/a b" >/dev/null'
check "a relative entry fails" '! v17_entry_from_export_log glm53-fp4-local <<<"Exported cache entry: c/glm53-fp4-local/v1" >/dev/null'
check "an entry names its MODEL@VERSION core" \
  '[ "$(v17_core_of_entry /flare-home/.cache/flare/cores/models/glm53-fp4-local/gb202-tp2-1)" = glm53-fp4-local@gb202-tp2-1 ]'

# --- receipt ---------------------------------------------------------------------
receipt=$'model=glm53-fp4-local\ncore=glm53-fp4-local@gb202-tp2-1\nprefill=rowshard\nchunk=12288'
receipt+=$'\nhyperflare_inference='"$HFI"$'\nrecipes='"$HFR"$'\nflashinfer='"$FI"$'\nrecipes_patches='"$RP"
check "a receipt yields its core" '[ "$(v17_receipt_core glm53-fp4-local rowshard <<<"$receipt")" = glm53-fp4-local@gb202-tp2-1 ]'
# A core compiles its kernels and graphs from the sources it was exported with, so a
# receipt from an earlier pin is refused, never served under today's labels.
for source in hyperflare_inference recipes flashinfer; do
  # shellcheck disable=SC2001 # a line-anchored edit of a multi-line receipt; ${//} has no ^
  stale="$(sed "s/^$source=.*/$source=$OTHER/" <<<"$receipt")"
  out="$(v17_receipt_core glm53-fp4-local rowshard <<<"$stale")" || true
  check "a core exported from another $source is refused, naming it" '[[ "$out" == "the core was exported from $source $OTHER, expected "* ]]'
  out="$(v17_receipt_core glm53-fp4-local rowshard <<<"$(grep -v "^$source=" <<<"$receipt")")" || true
  check "a receipt without its $source line is refused" '[[ "$out" == "the core was exported from $source <none>, expected "* ]]'
done
# The recipes patches shape the export plan only (host embedding, row-shard headroom);
# a core from an earlier patch set is still a core of these sources.
check "a core from an earlier patch set still serves" \
  '[ "$(v17_receipt_core glm53-fp4-local rowshard <<<"${receipt/recipes_patches=$RP/recipes_patches=$OTHER_DIGEST}")" = glm53-fp4-local@gb202-tp2-1 ]'
check "a core from before the patch set still serves" \
  '[ "$(v17_receipt_core glm53-fp4-local rowshard <<<"$(grep -v "^recipes_patches=" <<<"$receipt")")" = glm53-fp4-local@gb202-tp2-1 ]'
out="$(v17_receipt_core glm53-fp4-local baseline <<<"$receipt")" || true
check "a receipt for the other mode is refused" '[ "$out" = "the receipt is for prefill '"'"'rowshard'"'"', expected baseline" ]'
check "a receipt for another model is refused" \
  '! v17_receipt_core glm53-fp4-local rowshard <<<"${receipt/core=glm53-fp4-local/core=glm53-uncensored}" >/dev/null'
check "a receipt naming two cores is refused" \
  '! v17_receipt_core glm53-fp4-local rowshard <<<"$receipt"$'"'"'\ncore=glm53-fp4-local@x'"'"' >/dev/null'
check "a receipt without a core is refused" \
  '! v17_receipt_core glm53-fp4-local rowshard <<<"prefill=rowshard" >/dev/null'
check "a receipt without a prefill line is refused" \
  '! v17_receipt_core glm53-fp4-local rowshard <<<"$(grep -v "^prefill=" <<<"$receipt")" >/dev/null'
check "a core version with a slash is refused" \
  '! v17_receipt_core glm53-fp4-local rowshard <<<"${receipt/@gb202-tp2-1/@a/b}" >/dev/null'

if [ "$failures" -ne 0 ]; then
  echo "glm53-v17-hyperflare unit: $failures of $cases checks FAILED" >&2
  exit 1
fi
echo "glm53-v17-hyperflare unit: PASS ($cases checks)"
