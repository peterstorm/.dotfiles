#!/usr/bin/env bash
# Unit test for the pure functions in scripts/inference/deepseek/ds41-trellismx/pins.sh:
# the image-label check, the closure predicate, the embedding-table, cache-size, slot and
# PCIe resolvers, the host-memory and disk-space shortfalls, and the manifest census. Examples
# pin the boundaries; seeded generators check properties that do not restate the code (a
# shortfall is the least top-up that fits, resolution is idempotent and monotone, the
# census ignores record order, the closure holds exactly the manifest's files and is
# closed under the TP2 deployment's own paths). Sourcing defines values and functions only;
# nothing here touches Docker, a GPU or the network.
# shellcheck disable=SC2034,SC2016,SC2154 # out/status are read inside check's eval strings; draw assigns through printf -v
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$ROOT/scripts/inference/deepseek/ds41-trellismx/pins.sh"
MANIFEST_FILE="$ROOT/scripts/inference/deepseek/ds41-trellismx/package.manifest"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

GIB_BYTES=1073741824
GIB_KIB=1048576
RANDOM=20261213 # seeded: every run draws the same cases
# draw VAR N: set VAR to a non-negative integer below N (N up to 2^45) from three draws
# of $RANDOM. It assigns in place: a $(…) subshell reseeds RANDOM, so draws taken that
# way would differ run to run whatever the seed.
draw() { printf -v "$1" '%d' $(((RANDOM << 30 | RANDOM << 15 | RANDOM) % $2)); }
SHA_A="$(printf 'a%.0s' {1..64})"

# --- image labels ----------------------------------------------------------------
PINNED="$TRELLISMX_FLARE_IMAGE $TRELLISMX_FLARE_VERSION $TRELLISMX_FLARE_REVISION"
check "the pinned labels match, silently" '[ -z "$(trellismx_image_matches_pins "$PINNED")" ]'
TAGGED="ghcr.io/local-inference-lab/flare:release"
out="$(trellismx_image_matches_pins "$TAGGED $TRELLISMX_FLARE_VERSION $TRELLISMX_FLARE_REVISION")" && status=0 || status=$?
check "an image built from a tag, not the digest, is refused by name" \
  '[ "$status" = 1 ] && [ "$out" = "flare image $TAGGED, expected $TRELLISMX_FLARE_IMAGE" ]'
out="$(trellismx_image_matches_pins "$TRELLISMX_FLARE_IMAGE 0.7.3 $TRELLISMX_FLARE_REVISION")" && status=0 || status=$?
check "another flare version is refused by name" '[ "$status" = 1 ] && [ "$out" = "flare version 0.7.3, expected $TRELLISMX_FLARE_VERSION" ]'
out="$(trellismx_image_matches_pins "$TRELLISMX_FLARE_IMAGE $TRELLISMX_FLARE_VERSION ${SHA_A:0:40}")" && status=0 || status=$?
check "another flare commit is refused by name" \
  '[ "$status" = 1 ] && [ "$out" = "flare revision ${SHA_A:0:40}, expected $TRELLISMX_FLARE_REVISION" ]'
out="$(trellismx_image_matches_pins " ")" && status=0 || status=$?
check "an image without labels is refused" '[ "$status" = 1 ] && [ "$out" = "flare image <none>, expected $TRELLISMX_FLARE_IMAGE" ]'
out="$(trellismx_image_matches_pins "$PINNED extra")" && status=0 || status=$?
check "trailing label text is refused" '[ "$status" = 1 ] && [ "$out" = "unexpected label text '\''extra'\''" ]'
check "the image tag names the runtime version and the digest's first 12 hex digits" \
  '[ "$TRELLISMX_IMAGE" = "peterstorm/flare-ds41-trellismx:flare-$TRELLISMX_FLARE_VERSION-$(cut -c1-12 <<<"${TRELLISMX_FLARE_IMAGE##*sha256:}")" ]'

# --- the TP2 closure -------------------------------------------------------------
MANIFEST="$(<"$MANIFEST_FILE")"
while read -r _sha _size path; do
  check "manifest file $path is in the closure" 'trellismx_in_closure "$path"'
done <<<"$MANIFEST"
# The revision's files outside gb202-tp2's closure (the HF tree at the pinned revision,
# 2026-12-13): the TP1 weights and the two pooled deployments.
for path in weights/tp1/rank-0/group-000.safetensors weights/tp1/rank-0/group-012.safetensors \
  deployments/gb202-tp1-pool/rank-0/graphs.safetensors deployments/gb202-tp1-pool/rank-0/kernels.safetensors \
  deployments/gb202-tp2-pool/rank-0/graphs.safetensors deployments/gb202-tp2-pool/rank-1/initial-state.safetensors \
  deployments/gb202-tp2-pool/rank-1/kernels.safetensors; do
  check "$path is outside the closure" '! trellismx_in_closure "$path"'
done
for path in "" /model.safetensors ../model.safetensors weights/tp2/../tp1/rank-0/group-000.safetensors \
  deployments/gb202-tp2/../gb202-tp1-pool/rank-0/kernels.safetensors weights/tp2/rank-0/../../../etc/x.json; do
  check "path '$path' is refused, whatever it names" '! trellismx_in_closure "$path"'
done
for _ in $(seq 100); do
  draw rank 2; draw group 1000; draw layer 1000
  for path in "weights/tp2/rank-$rank/group-$group.safetensors" "deployments/$TRELLISMX_DEPLOYMENT/rank-$rank/x-$layer.safetensors" \
    "weights/shard-0$rank/extents-experts-seg-$layer.safetensors"; do
    check "TP2's own path $path is in the closure" 'trellismx_in_closure "$path"'
    check "its TP1 twin ${path/tp2/tp1} is not" '[ "${path/tp2/tp1}" = "$path" ] || ! trellismx_in_closure "${path/tp2/tp1}"'
  done
done

# --- embedding tables ------------------------------------------------------------
check "disk serves on desktop's 96 GB" '[ "$(trellismx_resolve_embedding_tables disk $((96 * GIB_KIB)))" = disk ]'
check "ram is refused on desktop's 96 GB" '! trellismx_resolve_embedding_tables ram $((96 * GIB_KIB)) 2>/dev/null'
check "ram at exactly 320 GiB serves" '[ "$(trellismx_resolve_embedding_tables ram "$TRELLISMX_RAM_TABLES_MIN_KIB")" = ram ]'
check "ram one KiB under 320 GiB is refused" '! trellismx_resolve_embedding_tables ram $((TRELLISMX_RAM_TABLES_MIN_KIB - 1)) 2>/dev/null'
err="$(trellismx_resolve_embedding_tables ram $((96 * GIB_KIB)) 2>&1 >/dev/null)" && status=0 || status=$?
check "the ram refusal is status 2 and names the host's GiB" '[ "$status" = 2 ] && [[ "$err" == *"this host has 96 GiB (use disk)"* ]]'
for mode in "" Disk nvme ram2; do
  check "mode '$mode' is refused" '! trellismx_resolve_embedding_tables "$mode" $((512 * GIB_KIB)) 2>/dev/null'
done
for memory in "" 96G -1 1.5; do
  check "memory '$memory' is refused" '! trellismx_resolve_embedding_tables disk "$memory" 2>/dev/null'
done
for _ in $(seq 200); do
  draw mem $((1024 * GIB_KIB)); draw more $((64 * GIB_KIB))
  for mode in disk ram; do
    if got="$(trellismx_resolve_embedding_tables "$mode" "$mem" 2>/dev/null)"; then
      check "resolving $mode at $mem KiB is idempotent" '[ "$(trellismx_resolve_embedding_tables "$got" "$mem")" = "$got" ]'
      check "a host with more memory still serves $mode ($mem + $more KiB)" \
        '[ "$(trellismx_resolve_embedding_tables "$mode" $((mem + more)))" = "$mode" ]'
    else
      check "only ram is ever refused for memory ($mem KiB)" '[ "$mode" = ram ]'
    fi
  done
done

# A model without tables (Nano's pins set TRELLISMX_DEFAULT_TABLES=none) takes none and nothing
# else, and none is refused for a model that has them: a launch cannot describe tables it lacks.
no_tables() { local TRELLISMX_DEFAULT_TABLES=none TRELLISMX_MODEL_NAME=Tableless; "$@"; }
check "a model without tables resolves none, on any host" '[ "$(no_tables trellismx_resolve_embedding_tables none "$GIB_KIB")" = none ]'
for mode in disk ram "" None; do
  err="$(no_tables trellismx_resolve_embedding_tables "$mode" $((512 * GIB_KIB)) 2>&1 >/dev/null)" && status=0 || status=$?
  check "a model without tables refuses '$mode' by name" '[ "$status" = 2 ] && [[ "$err" == *"Tableless has no Engram tables"* ]]'
done
check "a model with tables refuses none" '! trellismx_resolve_embedding_tables none $((512 * GIB_KIB)) 2>/dev/null'
check "the row cache defaults to 32G for tables, 0G without" \
  '[ "$(trellismx_default_row_cache disk) $(trellismx_default_row_cache ram) $(trellismx_default_row_cache none)" = "32G 32G 0G" ]'
check "tables reach flare as their storage and row cache" \
  '[ "$(trellismx_embedding_table_args disk 32G | paste -sd" ")" = "--embedding-table-storage disk --embedding-table-cache-size 32G" ]'
check "no tables, no table argument" '[ -z "$(trellismx_embedding_table_args none 0G)" ]'
check "a row cache without tables is refused" 'trellismx_embedding_table_args none 4G >/dev/null 2>&1; [ $? = 2 ]'
for tables in disk ram none; do
  check "the default row cache always fits its tables ($tables)" \
    'trellismx_embedding_table_args "$tables" "$(trellismx_default_row_cache "$tables")" >/dev/null'
done

# --- cards -----------------------------------------------------------------------
check "one card is TP1, two are TP2" '[ "$(trellismx_tp_width 0) $(trellismx_tp_width 1) $(trellismx_tp_width 0,1)" = "1 1 2" ]'
for gpus in "" , 0, ,1 0,,1 all "0 1" 0,0 1,0,1 -1; do
  check "GPU list '$gpus' is refused" 'trellismx_tp_width "$gpus" >/dev/null 2>&1; [ $? = 2 ]'
done

# --- cache sizes (ROW_CACHE, PREFIX_CACHE) ---------------------------------------
for knob in ROW_CACHE PREFIX_CACHE; do
  for size in 0G 1G 16G 32G 48G 128G; do
    check "$knob $size parses to itself" '[ "$(trellismx_resolve_gib "$knob" "$size")" = "$size" ]'
    check "resolving $knob $size is idempotent" \
      '[ "$(trellismx_resolve_gib "$knob" "$(trellismx_resolve_gib "$knob" "$size")")" = "$size" ]'
  done
  for size in "" 16 16g 16GiB 016G 00G -1G 1.5G "16G "; do
    check "$knob '$size' is refused" '! trellismx_resolve_gib "$knob" "$size" 2>/dev/null'
  done
  err="$(trellismx_resolve_gib "$knob" 32GiB 2>&1 >/dev/null)" && status=0 || status=$?
  check "the $knob refusal is status 2 and names the knob" '[ "$status" = 2 ] && [[ "$err" == "error: $knob must be whole gibibytes"* ]]'
done

# --- serving slots (MAX_CONCURRENCY) ---------------------------------------------
for n in 1 8 "$TRELLISMX_CORE_SLOTS"; do
  check "MAX_CONCURRENCY $n parses to itself" '[ "$(trellismx_resolve_concurrency "$n")" = "$n" ]'
done
for n in "" 0 08 -1 1.5 "8 " x $((TRELLISMX_CORE_SLOTS + 1)) 99999999999999999999; do
  check "MAX_CONCURRENCY '$n' is refused" '! trellismx_resolve_concurrency "$n" 2>/dev/null'
done
err="$(trellismx_resolve_concurrency 17 2>&1 >/dev/null)" && status=0 || status=$?
check "the slot refusal is status 2 and names the core'\''s slots" '[ "$status" = 2 ] && [[ "$err" == *"from 1 to the core'\''s 16 slots" ]]'
for _ in $(seq 100); do
  draw n 40
  if got="$(trellismx_resolve_concurrency "$n" 2>/dev/null)"; then
    check "an accepted slot count ($n) lies within the core and resolves to itself"       '((n >= 1 && n <= TRELLISMX_CORE_SLOTS)) && [ "$(trellismx_resolve_concurrency "$got")" = "$n" ]'
  else
    check "a refused slot count ($n) lies outside the core" '((n < 1 || n > TRELLISMX_CORE_SLOTS))'
  fi
done

# --- PCIe performance check ------------------------------------------------------
check "enforce adds no argument" '[ -z "$(trellismx_pcie_perf_check_args enforce)" ]'
check "bypass adds flare'\''s bypass flag" '[ "$(trellismx_pcie_perf_check_args bypass)" = --bypass-performance-check ]'
for mode in "" Bypass skip; do
  check "PCIe mode '$mode' is refused" '! trellismx_pcie_perf_check_args "$mode" 2>/dev/null'
done

# --- host memory -----------------------------------------------------------------
BASE_KIB=$((TRELLISMX_HOST_BASE_GIB * GIB_KIB))
check "exactly base + both caches is enough" '[ "$(trellismx_host_memory_shortfall $((BASE_KIB + 48 * GIB_KIB)) 16G 32G)" = 0 ]'
check "one KiB short rounds up to 1 GiB" '[ "$(trellismx_host_memory_shortfall $((BASE_KIB + 48 * GIB_KIB - 1)) 16G 32G)" = 1 ]'
check "no caches need only the base" '[ "$(trellismx_host_memory_shortfall "$BASE_KIB" 0G 0G)" = 0 ]'
check "an empty host lacks base + both caches" '[ "$(trellismx_host_memory_shortfall 0 16G 32G)" = $((TRELLISMX_HOST_BASE_GIB + 48)) ]'
# Desktop: 96 GB of RAM, ~93 GiB MemTotal; the defaults must fit once a primary has stopped.
check "the defaults fit in desktop's ~85 GiB available after a stop" '[ "$(trellismx_host_memory_shortfall $((85 * GIB_KIB)) 16G 32G)" = 0 ]'
check "the card's 112G row cache does not fit desktop" '[ "$(trellismx_host_memory_shortfall $((93 * GIB_KIB)) 16G 112G)" != 0 ]'
for bad in "x 16G 32G" "-5 16G 32G" "100 16 32G" "100 16G 32GiB" "100 16G" "100  32G"; do
  read -r a p r <<<"$bad"
  check "host memory input '$bad' is status 2" 'trellismx_host_memory_shortfall "$a" "${p:-}" "${r:-}" >/dev/null; [ $? = 2 ]'
done
for _ in $(seq 300); do
  draw avail $((128 * GIB_KIB)); draw prefix_gib 64; draw rows_gib 64; prefix="${prefix_gib}G"; rows="${rows_gib}G"
  s="$(trellismx_host_memory_shortfall "$avail" "$prefix" "$rows")"
  check "topping $avail KiB up by the shortfall ($s GiB, $prefix, $rows) fits" \
    '[ "$(trellismx_host_memory_shortfall $((avail + s * GIB_KIB)) "$prefix" "$rows")" = 0 ]'
  if [ "$s" != 0 ]; then
    check "one GiB less than the shortfall ($s GiB, $prefix, $rows, $avail KiB) does not fit" \
      '[ "$(trellismx_host_memory_shortfall $((avail + (s - 1) * GIB_KIB)) "$prefix" "$rows")" != 0 ]'
  fi
  check "a larger prefix cache never needs less ($prefix vs +8G at $avail KiB)" \
    '(( $(trellismx_host_memory_shortfall "$avail" "$((${prefix%G} + 8))G" "$rows") >= s ))'
  check "the two caches trade one for one ($prefix + $rows at $avail KiB)" \
    '[ "$(trellismx_host_memory_shortfall "$avail" "$rows" "$prefix")" = "$s" ]'
done

# --- disk space ------------------------------------------------------------------
check "an empty filesystem lacks package + margin" \
  '[ "$(trellismx_space_shortfall 0 0)" = $((TRELLISMX_BYTES + TRELLISMX_FREE_MARGIN_BYTES)) ]'
check "a complete package needs only the margin free" '[ "$(trellismx_space_shortfall "$TRELLISMX_FREE_MARGIN_BYTES" "$TRELLISMX_BYTES")" = 0 ]'
check "one byte under the margin is short by one" \
  '[ "$(trellismx_space_shortfall $((TRELLISMX_FREE_MARGIN_BYTES - 1)) "$TRELLISMX_BYTES")" = 1 ]'
check "desktop's ~130 GiB free cannot take a fresh download" '[ "$(trellismx_space_shortfall $((130 * GIB_BYTES)) 0)" != 0 ]'
check "more present than the package holds is status 2" 'trellismx_space_shortfall 0 $((TRELLISMX_BYTES + 1)) >/dev/null; [ $? = 2 ]'
for bad in "x 0" "0 -1" "1e9 0" " 0"; do
  read -r f p <<<"$bad"
  check "space input '$bad' is status 2" 'trellismx_space_shortfall "${f:-}" "${p:-}" >/dev/null; [ $? = 2 ]'
done
for _ in $(seq 300); do
  draw free $((600 * GIB_BYTES)); draw present $((TRELLISMX_BYTES + 1)); draw more $((TRELLISMX_BYTES - present + 1))
  s="$(trellismx_space_shortfall "$free" "$present")"
  check "freeing the shortfall ($s bytes) makes the download fit" '[ "$(trellismx_space_shortfall $((free + s)) "$present")" = 0 ]'
  if [ "$s" != 0 ]; then
    check "one byte less than the shortfall ($s) does not fit" '[ "$(trellismx_space_shortfall $((free + s - 1)) "$present")" = 1 ]'
  fi
  check "more of the package present never needs more room" \
    '(( $(trellismx_space_shortfall "$free" $((present + more))) <= s ))'
done

# --- manifest census -------------------------------------------------------------
check "the checked-in manifest is the pinned census" \
  '[ "$(trellismx_manifest_census <<<"$MANIFEST")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ]'
check "blank lines do not count" '[ "$(printf "\n%s 5 a\n\n" "$SHA_A" | trellismx_manifest_census)" = "1 5" ]'
for bad in "$SHA_A 0 a" "$SHA_A 5" "${SHA_A^^} 5 a" "${SHA_A:1} 5 a" "$SHA_A 5 a b" "$SHA_A -5 a"; do
  check "manifest record '${bad:60}' is refused" '! trellismx_manifest_census <<<"$bad" >/dev/null'
done
for seed in 1 2 3 4 5; do
  shuffled="$(shuf --random-source=<(yes "$seed") <<<"$MANIFEST")"
  check "the census ignores record order (shuffle $seed)" \
    '[ "$(trellismx_manifest_census <<<"$shuffled")" = "$TRELLISMX_FILES $TRELLISMX_BYTES" ]'
done
draw extra_size 1000000; extra_size=$((extra_size + 1))
check "one more record adds one file and its size" \
  '[ "$(printf "%s\n%s %s extra\n" "$MANIFEST" "$SHA_A" "$extra_size" | trellismx_manifest_census)" = "$((TRELLISMX_FILES + 1)) $((TRELLISMX_BYTES + extra_size))" ]'

# --- formatting ------------------------------------------------------------------
check "the package is 359.84 GiB" '[ "$(trellismx_gib "$TRELLISMX_BYTES")" = 359.84 ]'

if [ "$failures" -gt 0 ]; then
  echo "ds41-trellismx unit: $failures of $cases checks failed" >&2
  exit 1
fi
echo "ds41-trellismx unit: all $cases checks passed"
