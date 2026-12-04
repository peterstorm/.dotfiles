# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for the DeepSeek-V4.1-Flash-1017 TrellisMX 2.25 bpw Flare package (gb202, TP2):
# brandonmusic's prepared Hyperflare/Flare runtime package with its own prebuilt
# runner, served on desktop's two RTX PRO 6000 Blackwell cards as a test profile.
# Every value is pinned once here. The download, image, run and switch scripts and
# tests/ds41-trellismx-contract.sh read it from here, and
# tests/ds41-trellismx-unit.sh tests the pure functions. Source it: it defines
# values and pure functions only.
#
# Runbook: scripts/inference/runbooks/ds41-trellismx-flare-runbook-2026-12-04.md

# --- the package -----------------------------------------------------------------
# The gb202 branch of the repository as it stood on 2026-12-01T18:13:16Z. `main`
# holds only the model card; the runtime package is on this revision.
TRELLISMX_REPO="brandonmusic/deepseek-v41-flash-exl3-tr3-qec-flare"
TRELLISMX_REVISION="6ce36cefa20b7f52037c908caebc6e37ed9a08bb"
# package.manifest is every file at that revision, as `sha256 size path`: the LFS
# objects' own sha256, and for the 13 small git files a sha256 taken on 2026-12-04.
# It is checked by digest before anything trusts it.
TRELLISMX_MANIFEST_SHA256="5d359eea1fcadf41ccc96b9046afbae7c0485bb27d892017109beabdc51a9797"
TRELLISMX_FILES=116
TRELLISMX_BYTES=388348261488 # 361.68 GiB: 172.26 GiB TP2 weights, 189.36 GiB deployment (Engram 188.8)
# The signed core (manifest + signatures), the runner and the publisher profile,
# also in package.manifest; named here because the image and the launch use them.
TRELLISMX_CORE_SHA256="fd6c1399e984ba399fc345bef6fb4b6dada8da251355c86f8464a4b85f10265d"
TRELLISMX_RUNNER_SHA256="e79ab6a28ae442b128a110a2e8c03a2ab856144009ddb7e052a4e0a334728c73"
TRELLISMX_PUBLISHER_KEYS_SHA256="25bac7b8ce58600599b1d8a104b8d99056335f3c545f3cb472cf5d25c5c0602a"

# --- trust -----------------------------------------------------------------------
# The publisher namespace and the sha256 of its ed25519 public key (publisher.json).
# Checked offline against the pinned runner on 2026-12-04: the core's 4 signatures
# verify, a different key is refused ("must exactly match the authenticated key and
# namespace"), and this one is accepted for unattended first use.
# A rehearsal of the full launch in the built image (no GPU) went on to verify the
# stored data, prepare both ranks and record the key in the trust store; it stopped
# only at "libcuda.so.1: cannot open shared object file".
TRELLISMX_PUBLISHER="brandonmusic"
TRELLISMX_SIGNING_PUBLIC_KEY="24f61ada1645fa6b411a2a6c7ec5f1900ce3e757af87f9d2680766f7c2c2126f"
TRELLISMX_SIGNING_KEY_FINGERPRINT="c9532088cde6bc3f565383e0b5ea897ff9319090f694049ec1ce68221045870f"

# --- the image -------------------------------------------------------------------
# The runner needs glibc >= 2.39; Debian 13 has 2.41. The kernels were built with
# CUDA 13.2, so the host driver must be on the 595 line or newer (desktop: 595.x).
TRELLISMX_BASE_IMAGE="debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:runner-${TRELLISMX_RUNNER_SHA256:0:12}"
TRELLISMX_LABEL_RUNNER="ai.peterstorm.inference.flare-runner-sha256"
TRELLISMX_LABEL_BASE="ai.peterstorm.inference.base-image"

# --- the profile -----------------------------------------------------------------
TRELLISMX_CONTAINER="ds41-flash-trellismx-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-trellismx-tp2"
# package/ (the hf --local-dir checkout, mounted read-only) and flare-home/ (the
# trust store) live here. The Engram tables are read from it while serving, so it
# must be local NVMe.
TRELLISMX_DEFAULT_ROOT="/models/nvme2/ds41-trellismx"

# --- host budgets ----------------------------------------------------------------
# Free space left on the filesystem after the download completes. A full filesystem
# stalls the profile that serves from it, so the downloader refuses without this
# much room to spare.
TRELLISMX_FREE_MARGIN_BYTES=$((32 * 1024 * 1024 * 1024))
# The card: `--embedding-table-storage ram` wants at least 320 GiB of host RAM;
# below that the Engram tables are read from disk.
TRELLISMX_RAM_TABLES_MIN_KIB=$((320 * 1024 * 1024))
# The card: disk tables take "~70 GiB host RAM including a 48 GiB prefix cache",
# so ~22 GiB besides the prefix cache (row cache, resident scales, runtime).
TRELLISMX_HOST_BASE_GIB=22

# --- pure functions --------------------------------------------------------------

# trellismx_image_labels_format: the docker inspect --format string that prints the
# runner and base-image labels on one line, space-separated.
trellismx_image_labels_format() {
  printf '{{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}}' \
    "$TRELLISMX_LABEL_RUNNER" "$TRELLISMX_LABEL_BASE"
}

# trellismx_image_matches_pins "RUNNER BASE": status 0 when an image's two labels
# are exactly the pins; otherwise status 1 and the first mismatch on stdout.
trellismx_image_matches_pins() {
  local runner base extra
  read -r runner base extra <<<"$1"
  if [ -n "$extra" ]; then echo "unexpected label text '$extra'"; return 1; fi
  if [ "$runner" != "$TRELLISMX_RUNNER_SHA256" ]; then
    echo "runner ${runner:-<none>}, expected $TRELLISMX_RUNNER_SHA256"; return 1
  fi
  if [ "$base" != "$TRELLISMX_BASE_IMAGE" ]; then
    echo "base image ${base:-<none>}, expected $TRELLISMX_BASE_IMAGE"; return 1
  fi
}

# trellismx_resolve_embedding_tables MODE MEM_TOTAL_KIB: MODE when this host can
# hold the Engram tables that way, else status 2 with the reason on stderr. `ram`
# needs the card's 320 GiB; `disk` serves anywhere the package is on local NVMe.
trellismx_resolve_embedding_tables() {
  local mode="$1" mem_total_kib="$2"
  [[ "$mem_total_kib" =~ ^[0-9]+$ ]] || {
    echo "error: host memory '$mem_total_kib' is not a whole number of KiB" >&2; return 2
  }
  case "$mode" in
    disk) ;;
    ram)
      ((mem_total_kib >= TRELLISMX_RAM_TABLES_MIN_KIB)) || {
        echo "error: EMBEDDING_TABLES=ram needs 320 GiB of host RAM; this host has $((mem_total_kib / 1024 / 1024)) GiB (use disk)" >&2
        return 2
      }
      ;;
    *) echo "error: unknown EMBEDDING_TABLES '$mode' (known: disk ram)" >&2; return 2 ;;
  esac
  echo "$mode"
}

# trellismx_resolve_prefix_cache SIZE: SIZE when it is whole gibibytes (16G, or 0G
# for none), else status 2 on stderr. Flare takes other units too; one unit keeps the
# host-memory budget a sum of whole GiB.
trellismx_resolve_prefix_cache() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)G$ ]] || {
    echo "error: PREFIX_CACHE must be whole gibibytes, e.g. 16G (0G disables it)" >&2; return 2
  }
  echo "$1"
}

# trellismx_host_memory_shortfall MEM_AVAILABLE_KIB PREFIX_CACHE: the GiB the host
# lacks to serve with disk tables and this prefix cache (0 when it has enough,
# rounded up otherwise), or status 2 for input that is not a size.
trellismx_host_memory_shortfall() {
  local available_kib="$1" prefix="$2" need_kib
  [[ "$available_kib" =~ ^[0-9]+$ && "$prefix" =~ ^(0|[1-9][0-9]*)G$ ]] || return 2
  need_kib=$(((TRELLISMX_HOST_BASE_GIB + ${prefix%G}) * 1024 * 1024))
  if ((available_kib >= need_kib)); then
    echo 0
  else
    echo $(((need_kib - available_kib + 1024 * 1024 - 1) / 1024 / 1024))
  fi
}

# trellismx_space_shortfall FREE_BYTES PRESENT_BYTES: the bytes the filesystem lacks
# to finish the download and keep the margin (0 when it fits), or status 2 for input
# that is not a byte count of this package. PRESENT_BYTES is what already downloaded.
trellismx_space_shortfall() {
  local free="$1" present="$2" need
  [[ "$free" =~ ^[0-9]+$ && "$present" =~ ^[0-9]+$ ]] || return 2
  ((present <= TRELLISMX_BYTES)) || return 2
  need=$((TRELLISMX_BYTES - present + TRELLISMX_FREE_MARGIN_BYTES))
  if ((free >= need)); then echo 0; else echo $((need - free)); fi
}

# trellismx_manifest_census < MANIFEST: "FILES BYTES" for a `sha256 size path`
# manifest, or status 1 at the first record that is not one.
trellismx_manifest_census() {
  local sha size path extra files=0 bytes=0
  while read -r sha size path extra; do
    [ -n "$sha$size$path$extra" ] || continue
    [[ "$sha" =~ ^[0-9a-f]{64}$ && "$size" =~ ^[1-9][0-9]*$ && -n "$path" && -z "$extra" ]] || return 1
    files=$((files + 1))
    bytes=$((bytes + size))
  done
  echo "$files $bytes"
}

# trellismx_pcie_perf_check_args MODE: the flare argument MODE adds (enforce: none,
# bypass: --bypass-performance-check), else status 2 on stderr. Desktop runs with
# NVreg_EnablePCIERelaxedOrderingMode=0, which flare's PCIe check refuses at TP2.
trellismx_pcie_perf_check_args() {
  case "$1" in
    enforce) ;;
    bypass) echo --bypass-performance-check ;;
    *) echo "error: PCIE_PERF_CHECK must be enforce (default) or bypass" >&2; return 2 ;;
  esac
}

# trellismx_gib BYTES: BYTES as GiB with two decimals, for messages.
trellismx_gib() {
  awk -v b="$1" 'BEGIN { printf "%.2f", b / 1073741824 }'
}
