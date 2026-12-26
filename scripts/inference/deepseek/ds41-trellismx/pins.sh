# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for the DeepSeek-V4.1-Flash-1017 TrellisMX 2.35 bpw Flare package (gb202, TP2):
# Local Inference Lab's prepared, signed Flare core, served on desktop's two RTX PRO
# 6000 Blackwell cards by their published Flare runtime: the `trellis` primary since
# 2026-12-13 (scripts/inference/switch-primary.sh). Every value is pinned once here. The download, image, run and
# switch scripts and tests/ds41-trellismx-contract.sh read it from here, and
# tests/ds41-trellismx-unit.sh tests the pure functions. Source it: it defines values
# and pure functions only.
#
# Runbook: scripts/inference/runbooks/ds41-trellismx-flare-runbook-2026-12-13.md

# --- the package -----------------------------------------------------------------
# The gb202 branch as it stood at 2026-12-12T03:39:01Z ("unified TP=1/2 core rebuild
# with FI #381 Lamport fix & 7.03M KV"). `main` holds only the model card; the
# runtime package is on this revision.
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1017-TrellisMX-2.35bpw-FLARE"
TRELLISMX_REVISION="72268d7daeb4b5943e16bc135f719a4fef510662"
# One signed core holds three deployments over shared weights (gb202-tp2,
# gb202-tp2-pool, gb202-tp1-pool). This profile serves the resident TP2 one and
# downloads only its closure, the files these patterns select. The signatures verify
# against the closure alone (offline rehearsal, 2026-12-13: "12.9 MiB primary +
# 359.82 GiB in 138 companion files").
TRELLISMX_DEPLOYMENT="gb202-tp2"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes '*.md' LICENSE '*.json' model.safetensors
  'weights/shared/*' 'weights/shard-00/*' 'weights/shard-01/*' 'weights/tp2/*'
  "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest is every closure file at that revision, as `sha256 size path`: the
# LFS objects' own sha256, and for the 6 small git files a sha256 taken on 2026-12-13.
# It is checked by digest before anything trusts it.
TRELLISMX_MANIFEST_SHA256="252b85211d264429a84de0b038a877d694704ad3f42eed2e99027204ca9914c3"
TRELLISMX_FILES=145
TRELLISMX_BYTES=386370913372 # 359.84 GiB of the revision's 370.52 GiB (Engram 188.8 GiB)
# The signed core (manifest + signatures) and the publisher profile, also in
# package.manifest; named here because the launch uses them.
TRELLISMX_CORE_SHA256="cf0bb32048f123c0f530347bc1a7601227ee23f7caa4beea174e631ceacf9089"
TRELLISMX_PUBLISHER_KEYS_SHA256="4ff839ee27c45bf97b479146e75ee226f152f65d24533a73b0b3af618c4838ad"

# --- trust -----------------------------------------------------------------------
# The publisher namespace and the sha256 of its ed25519 public key (publisher.json).
# Checked offline against the pinned runtime on 2026-12-13: the core's 4 signatures
# verify, a different key or namespace is refused ("must exactly match the
# authenticated key and namespace"), and this pair is accepted for unattended first
# use. The launch then verified the stored rank data (549.6 MiB), prepared both ranks
# and stopped only at "libcuda.so.1: cannot open shared object file".
TRELLISMX_PUBLISHER="local-inference-lab"
TRELLISMX_SIGNING_PUBLIC_KEY="ff28cd31163a25ae8f340b0730e3671c2542f9a30ec01bdbedea793a97f7c37d"
TRELLISMX_SIGNING_KEY_FINGERPRINT="937c0143f6856d3ee8ad164f62e3d804bd825d7a8750d0accb9a5849f703a8c1"

# --- the runtime image -----------------------------------------------------------
# Local Inference Lab's published Flare runtime, the one the card verifies on
# (`flare:release`, tag 0.7.4), by digest. Its OCI labels name the version and the
# NVIDIA/hyperflare-inference commit; the image build adds a label naming the digest it
# was built from, and the build and run scripts check all three.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:4a43375c7258f30a1c641ca9c19c5e15cc1811b78efdae05a0657ef5b4d7d3fe"
TRELLISMX_FLARE_VERSION="0.7.4"
TRELLISMX_FLARE_REVISION="1204b6d1e03941487feb877e937a622cb47aea5b"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
TRELLISMX_LABEL_FLARE_IMAGE="ai.peterstorm.inference.flare-image"
TRELLISMX_LABEL_VERSION="org.opencontainers.image.version"
TRELLISMX_LABEL_REVISION="org.opencontainers.image.revision"
# How the image is built (build-ds41-trellismx-image.sh): ./Dockerfile adds only the uid 1000
# mapping to the published image. A package that needs a Flare newer than Local Inference Lab
# publishes sets Dockerfile.flare-binary and the upstream release tarball's URL and sha256.
TRELLISMX_DOCKERFILE="Dockerfile"
TRELLISMX_FLARE_BINARY_URL=""
TRELLISMX_FLARE_BINARY_SHA256=""

# --- the profile -----------------------------------------------------------------
# The model as the run script's messages name it.
TRELLISMX_MODEL_NAME="DeepSeek-V4.1-Flash-1017 TrellisMX"
TRELLISMX_CONTAINER="ds41-flash-trellismx-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-trellismx-tp2"
# The switch's name for it in messages, and its accepted-boot receipt (~/.local/state/ds41/).
TRELLISMX_PROFILE_LABEL="ds41-trellismx"
TRELLISMX_BOOT_RECEIPT_NAME="trellismx-boot-receipt.txt"
# The downloader's receipt for a verified package, in the same directory.
TRELLISMX_PACKAGE_RECEIPT_NAME="trellismx-package.txt"
# package/ (the hf --local-dir checkout, mounted read-only) and flare-home/ (the
# trust store) live here. The Engram tables are read from it while serving, so it
# must be local NVMe.
TRELLISMX_DEFAULT_ROOT="/models/nvme2/ds41-trellismx"
# The slots the core prepared captured graphs for: flare refuses a --max-concurrency
# above it. The run script's MAX_CONCURRENCY chooses how many of them serve, by default
# TRELLISMX_DEFAULT_CONCURRENCY (what switch-primary.sh serves, and what Pi sizes ARTEX for).
TRELLISMX_CORE_SLOTS=16
TRELLISMX_DEFAULT_CONCURRENCY=8
# The cards the deployment runs on, as flare's --gpus takes them (nvidia-smi's indexes): one
# rank per card, so the count is the TP width. The workstation gate checks these and no others.
TRELLISMX_GPUS="0,1"
# Where the Engram tables are read from by default (EMBEDDING_TABLES overrides it), or `none` for
# a model that has none: then no table argument is passed and no other mode is accepted.
TRELLISMX_DEFAULT_TABLES="disk"
# How the deployment drafts tokens: a container label, nothing reads it to serve.
TRELLISMX_SPECULATION="dspark-mtp7"
# The card's serving settings for gb202-tp2, fixed here rather than offered as knobs:
# DSpark MTP drafting 7 with adaptive verification inside 64 rows, and a KV cache
# sized from the GPU memory left once the weights and the serving slots' graphs and
# workspace are placed (so fewer slots leave more KV).
TRELLISMX_CARD_ARGS=(
  --mtp-draft-tokens 7
  --mtp-adaptive-verification
  --mtp-max-verification-token-budget 64
  --mtp-adaptive-verification-alpha 1.0
  --kv-cache-limit memory
)
# Environment the runtime's card asks for, as NAME=VALUE: none for 0.7.4. A package
# whose card sets one (1214 core v4 on 0.7.5) overrides this in its own pins.
TRELLISMX_RUNTIME_ENV=()

# --- host budgets ----------------------------------------------------------------
# Free space left on the filesystem after the download completes. A full filesystem
# stalls the profile that serves from it, so the downloader refuses without this
# much room to spare.
TRELLISMX_FREE_MARGIN_BYTES=$((32 * 1024 * 1024 * 1024))
# The card: `--embedding-table-storage ram` wants at least 320 GiB of host RAM;
# below that the Engram tables are read from disk.
TRELLISMX_RAM_TABLES_MIN_KIB=$((320 * 1024 * 1024))
# Host memory a disk-table launch needs besides its two caches (the Engram row cache
# and the prefix cache): the runtime plus the resident Engram scales (5.72 GiB).
# An estimate from the 2.25 card ("~70 GiB including a 48 GiB prefix cache" with the
# default 4 GiB row cache, so ~18 GiB besides both); the runbook's desktop procedure
# re-measures it.
TRELLISMX_HOST_BASE_GIB=18

# --- pure functions --------------------------------------------------------------

# trellismx_image_labels_format: the docker inspect --format string that prints the
# flare-image, version and revision labels on one line, space-separated.
trellismx_image_labels_format() {
  printf '{{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}}' \
    "$TRELLISMX_LABEL_FLARE_IMAGE" "$TRELLISMX_LABEL_VERSION" "$TRELLISMX_LABEL_REVISION"
}

# trellismx_image_matches_pins "FLARE_IMAGE VERSION REVISION": status 0 when an image's
# three labels are exactly the pins; otherwise status 1 and the first mismatch on stdout.
trellismx_image_matches_pins() {
  local image version revision extra
  read -r image version revision extra <<<"$1"
  if [ -n "$extra" ]; then echo "unexpected label text '$extra'"; return 1; fi
  if [ "$image" != "$TRELLISMX_FLARE_IMAGE" ]; then
    echo "flare image ${image:-<none>}, expected $TRELLISMX_FLARE_IMAGE"; return 1
  fi
  if [ "$version" != "$TRELLISMX_FLARE_VERSION" ]; then
    echo "flare version ${version:-<none>}, expected $TRELLISMX_FLARE_VERSION"; return 1
  fi
  if [ "$revision" != "$TRELLISMX_FLARE_REVISION" ]; then
    echo "flare revision ${revision:-<none>}, expected $TRELLISMX_FLARE_REVISION"; return 1
  fi
}

# trellismx_in_closure PATH: status 0 when PATH, relative to the package, is one of the
# served deployment's files (the ones the download fetches), else status 1. The
# patterns are hf's globs, where `*` also matches `/`, as in [[ == ]].
trellismx_in_closure() {
  local pattern
  [[ -n "$1" && "$1" != /* && "/$1/" != */../* ]] || return 1
  for pattern in "${TRELLISMX_CLOSURE_PATTERNS[@]}"; do
    # shellcheck disable=SC2053 # the right-hand side is a glob on purpose
    [[ "$1" == $pattern ]] && return 0
  done
  return 1
}

# trellismx_resolve_embedding_tables MODE MEM_TOTAL_KIB: MODE when this host can
# hold the Engram tables that way, else status 2 with the reason on stderr. `ram`
# needs the card's 320 GiB; `disk` serves anywhere the package is on local NVMe.
# A model without tables (TRELLISMX_DEFAULT_TABLES=none) takes `none` and nothing else.
trellismx_resolve_embedding_tables() {
  local mode="$1" mem_total_kib="$2"
  [[ "$mem_total_kib" =~ ^[0-9]+$ ]] || {
    echo "error: host memory '$mem_total_kib' is not a whole number of KiB" >&2; return 2
  }
  if [ "$TRELLISMX_DEFAULT_TABLES" = none ]; then
    [ "$mode" = none ] || {
      echo "error: $TRELLISMX_MODEL_NAME has no Engram tables; EMBEDDING_TABLES must be none, not '$mode'" >&2; return 2
    }
    echo none
    return
  fi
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

# trellismx_default_row_cache TABLES: the ROW_CACHE a launch with these tables gets by default.
trellismx_default_row_cache() {
  if [ "$1" = none ]; then echo 0G; else echo 32G; fi
}

# trellismx_embedding_table_args TABLES ROW_CACHE: flare's table arguments, one per line: none for
# a model without tables. Status 2 for a row cache with no tables to cache.
trellismx_embedding_table_args() {
  if [ "$1" != none ]; then
    printf '%s\n' --embedding-table-storage "$1" --embedding-table-cache-size "$2"
  elif [ "$2" != 0G ]; then
    echo "error: ROW_CACHE=$2 caches Engram rows, and $TRELLISMX_MODEL_NAME has none (use 0G)" >&2; return 2
  fi
}

# trellismx_tp_width GPUS: how many cards a --gpus list names, or status 2 on stderr when it is
# not a list of distinct card indexes.
trellismx_tp_width() {
  local -a indexes
  [[ "$1" =~ ^[0-9]+(,[0-9]+)*$ ]] || { echo "error: TRELLISMX_GPUS '$1' is not a list of card indexes" >&2; return 2; }
  IFS=, read -ra indexes <<<"$1"
  [ "$(printf '%s\n' "${indexes[@]}" | sort -u | wc -l)" = "${#indexes[@]}" ] || {
    echo "error: TRELLISMX_GPUS '$1' names a card twice" >&2; return 2
  }
  echo "${#indexes[@]}"
}

# trellismx_resolve_gib KNOB SIZE: SIZE when it is whole gibibytes (16G, or 0G for
# none), else status 2 naming KNOB on stderr. Flare takes other units too; one unit
# keeps the host-memory budget a sum of whole GiB.
trellismx_resolve_gib() {
  [[ "$2" =~ ^(0|[1-9][0-9]*)G$ ]] || {
    echo "error: $1 must be whole gibibytes, e.g. 16G (0G disables it)" >&2; return 2
  }
  echo "$2"
}

# trellismx_resolve_concurrency N: N when it is a whole number of slots from 1 to the
# core's TRELLISMX_CORE_SLOTS, else status 2 on stderr.
trellismx_resolve_concurrency() {
  [[ "$1" =~ ^[1-9][0-9]*$ ]] && (($1 <= TRELLISMX_CORE_SLOTS)) || {
    echo "error: MAX_CONCURRENCY must be a whole number from 1 to the core's $TRELLISMX_CORE_SLOTS slots" >&2; return 2
  }
  echo "$1"
}

# trellismx_host_memory_shortfall MEM_AVAILABLE_KIB PREFIX_CACHE ROW_CACHE: the GiB the
# host lacks to serve with disk tables and these two caches (0 when it has enough,
# rounded up otherwise), or status 2 for input that is not a size.
trellismx_host_memory_shortfall() {
  local available_kib="$1" prefix="$2" rows="$3" need_kib
  [[ "$available_kib" =~ ^[0-9]+$ && "$prefix" =~ ^(0|[1-9][0-9]*)G$ && "$rows" =~ ^(0|[1-9][0-9]*)G$ ]] || return 2
  need_kib=$(((TRELLISMX_HOST_BASE_GIB + ${prefix%G} + ${rows%G}) * 1024 * 1024))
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
