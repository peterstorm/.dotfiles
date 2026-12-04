#!/usr/bin/env bash
# Unit test for the pure functions in scripts/inference/deepseek/ds41-trellismx/pins.sh:
# the image-label check, the embedding-table, prefix-cache and PCIe resolvers, the
# host-memory and disk-space shortfalls, and the manifest census. Examples pin the
# boundaries; seeded generators check properties that do not restate the code (a
# shortfall is the least top-up that fits, resolution is idempotent and monotone,
# the census ignores record order). Sourcing defines values and functions only;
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
RANDOM=20261204 # seeded: every run draws the same cases
# draw VAR N: set VAR to a non-negative integer below N (N up to 2^45) from three draws
# of $RANDOM. It assigns in place: a $(…) subshell reseeds RANDOM, so draws taken that
# way would differ run to run whatever the seed.
draw() { printf -v "$1" '%d' $(((RANDOM << 30 | RANDOM << 15 | RANDOM) % $2)); }
SHA_A="$(printf 'a%.0s' {1..64})"

# --- image labels ----------------------------------------------------------------
PINNED="$TRELLISMX_RUNNER_SHA256 $TRELLISMX_BASE_IMAGE"
check "the pinned labels match, silently" '[ -z "$(trellismx_image_matches_pins "$PINNED")" ]'
out="$(trellismx_image_matches_pins "$SHA_A $TRELLISMX_BASE_IMAGE")" && status=0 || status=$?
check "another runner is refused by name" '[ "$status" = 1 ] && [ "$out" = "runner $SHA_A, expected $TRELLISMX_RUNNER_SHA256" ]'
out="$(trellismx_image_matches_pins "$TRELLISMX_RUNNER_SHA256 debian:trixie-slim")" && status=0 || status=$?
check "an unpinned base is refused by name" '[ "$status" = 1 ] && [[ "$out" == "base image debian:trixie-slim, expected "* ]]'
out="$(trellismx_image_matches_pins " ")" && status=0 || status=$?
check "an image without labels is refused" '[ "$status" = 1 ] && [ "$out" = "runner <none>, expected $TRELLISMX_RUNNER_SHA256" ]'
out="$(trellismx_image_matches_pins "$PINNED extra")" && status=0 || status=$?
check "trailing label text is refused" '[ "$status" = 1 ] && [ "$out" = "unexpected label text '\''extra'\''" ]'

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

# --- prefix cache ----------------------------------------------------------------
for size in 0G 1G 16G 48G 128G; do
  check "prefix cache $size parses to itself" '[ "$(trellismx_resolve_prefix_cache "$size")" = "$size" ]'
  check "resolving prefix cache $size is idempotent" \
    '[ "$(trellismx_resolve_prefix_cache "$(trellismx_resolve_prefix_cache "$size")")" = "$size" ]'
done
for size in "" 16 16g 16GiB 016G 00G -1G 1.5G "16G "; do
  check "prefix cache '$size' is refused" '! trellismx_resolve_prefix_cache "$size" 2>/dev/null'
done

# --- PCIe performance check ------------------------------------------------------
check "enforce adds no argument" '[ -z "$(trellismx_pcie_perf_check_args enforce)" ]'
check "bypass adds flare'\''s bypass flag" '[ "$(trellismx_pcie_perf_check_args bypass)" = --bypass-performance-check ]'
for mode in "" Bypass skip; do
  check "PCIe mode '$mode' is refused" '! trellismx_pcie_perf_check_args "$mode" 2>/dev/null'
done

# --- host memory -----------------------------------------------------------------
BASE_KIB=$((TRELLISMX_HOST_BASE_GIB * GIB_KIB))
check "exactly base + prefix is enough" '[ "$(trellismx_host_memory_shortfall $((BASE_KIB + 16 * GIB_KIB)) 16G)" = 0 ]'
check "one KiB short rounds up to 1 GiB" '[ "$(trellismx_host_memory_shortfall $((BASE_KIB + 16 * GIB_KIB - 1)) 16G)" = 1 ]'
check "no prefix cache needs only the base" '[ "$(trellismx_host_memory_shortfall "$BASE_KIB" 0G)" = 0 ]'
check "an empty host lacks base + prefix" '[ "$(trellismx_host_memory_shortfall 0 16G)" = $((TRELLISMX_HOST_BASE_GIB + 16)) ]'
for bad in "x 16G" "-5 16G" "100 16" "100 16GiB" "100 "; do
  read -r a p <<<"$bad"
  check "host memory input '$bad' is status 2" 'trellismx_host_memory_shortfall "$a" "${p:-}" >/dev/null; [ $? = 2 ]'
done
for _ in $(seq 300); do
  draw avail $((128 * GIB_KIB)); draw prefix_gib 64; prefix="${prefix_gib}G"
  s="$(trellismx_host_memory_shortfall "$avail" "$prefix")"
  check "topping $avail KiB up by the shortfall ($s GiB, $prefix) fits" \
    '[ "$(trellismx_host_memory_shortfall $((avail + s * GIB_KIB)) "$prefix")" = 0 ]'
  if [ "$s" != 0 ]; then
    check "one GiB less than the shortfall ($s GiB, $prefix, $avail KiB) does not fit" \
      '[ "$(trellismx_host_memory_shortfall $((avail + (s - 1) * GIB_KIB)) "$prefix")" != 0 ]'
  fi
  check "a larger prefix cache never needs less ($prefix vs +8G at $avail KiB)" \
    '(( $(trellismx_host_memory_shortfall "$avail" "$((${prefix%G} + 8))G") >= s ))'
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
MANIFEST="$(<"$MANIFEST_FILE")"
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
check "the package is 361.68 GiB" '[ "$(trellismx_gib "$TRELLISMX_BYTES")" = 361.68 ]'

if [ "$failures" -gt 0 ]; then
  echo "ds41-trellismx unit: $failures of $cases checks failed" >&2
  exit 1
fi
echo "ds41-trellismx unit: all $cases checks passed"
