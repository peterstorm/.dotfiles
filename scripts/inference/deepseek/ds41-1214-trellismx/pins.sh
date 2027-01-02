# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for Local Inference Lab's DeepSeek-V4.1-Flash-1214 BVT v4.1 HYB-E4M3 2.54 bpw Flare
# package (gb202, TP2, DCP=2, C=32 single-launch megakernel): the 2.35 bpw TrellisMX package's
# successor behind the same `deepseek` primary names (container, served id, Pi catalog id, dataset
# root). Sources the 1017 pins for the shared publisher trust pins (`local-inference-lab`, same
# signing key), host budgets and pure functions, and overrides the package, the Flare 0.8.0 runtime
# (LIL's pinned base image + NVIDIA/hyperflare-inference v0.8.0 release binary), the serving
# arguments and concurrency (16 of 32 slots), and the names and root.
#
# Runbook: scripts/inference/runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md (*BVT v4.1*).
SCRIPT_DIR_1214_TMX="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_TMX/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# gb202 as it stood at 2027-01-02T05:11:01Z ("gb202-tp1+tp2-202701020447"): the publisher's unified
# LCM=2 core, with the Kernel Stability Refresh (flashinfer#1006 coherent scratch loads, #1014 NaN-safe
# H24 MLA epilogue, hyperflare-blackwell-recipes#959; 0 device/NaN errors in the card's C=10..32 MTP-7
# soak). Same model and quantisation as before; the package was re-laid-out: canonical expert shards
# in weights/shard-00|01, shared tensors in weights/shared, per-TP metadata in weights/tp2, and three
# deployments (gb202-tp1-pool, gb202-tp2, gb202-tp2-pool). We serve gb202-tp2: 100 % VRAM-resident,
# DCP=2 KV (8,475,904 tokens), vision (image_concurrency=4), the card's 2x96 GB recommendation (it is
# the card describes the same resident DCP=2 layout the old gb202-tp2-dcp2 had). The closure leaves out the TP1 metadata, the two pool
# deployments and the card's SVG charts (assets/). The 8 Engram files (188.83 GiB) are byte-identical
# to the previous revision's, now under weights/shard-0{0,1}/ instead of deployments/.
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE"
TRELLISMX_REVISION="7101e1599a3fcf79fecd4937279029969d0b24b8"
TRELLISMX_DEPLOYMENT="gb202-tp2"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes '*.md' LICENSE '*.json' model.safetensors
  'weights/shared/*' 'weights/shard-00/*' 'weights/shard-01/*' 'weights/tp2/*'
  "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest: every closure file as `sha256 size path`, from the Hub API at this revision:
# the LFS objects' own sha256, and for the 5 small git files a sha256 of the content fetched at
# this revision, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="8e9c3c60ade2635c216e5fe893e2a67f6e3d74a2a564ce7de05aa56b2767251f"
TRELLISMX_FILES=139
TRELLISMX_BYTES=396201550740 # 368.99 GiB (139 runtime files; drops the TP1/pool metadata and 3 card SVGs)
# The signed core; publisher.json hashes to the 1017 pin (TRELLISMX_PUBLISHER_KEYS_SHA256,
# sourced): Local Inference Lab's same signing key signs both.
TRELLISMX_CORE_SHA256="8859e51b2a3f4b249d7e396fea2221484b12291b30fab750e39a391cac071467"

# --- the runtime image -----------------------------------------------------------
# The BVT v4.1 megakernel core requires Flare 0.8.0+. Local Inference Lab's pinned 0.7.5 base image
# with NVIDIA/hyperflare-inference v0.8.0's released Linux binary in place of its flare
# (Dockerfile.flare-binary), checked by sha256 during the build; v0.8.0 is commit 73a95ac8.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.8.0"
TRELLISMX_FLARE_REVISION="73a95ac8c240535f869a648079dcdf17b6620189"
TRELLISMX_DOCKERFILE="Dockerfile.flare-binary"
TRELLISMX_FLARE_BINARY_URL="https://github.com/NVIDIA/hyperflare-inference/releases/download/v${TRELLISMX_FLARE_VERSION}/flare-linux-amd64.tgz"
TRELLISMX_FLARE_BINARY_SHA256="58faeb0de9ca79742f5b4bddaa3dbe79d0823846c19bebf9bda9de080a8c573f"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_MAX_CONNECTIONS=32)

# --- serving ---------------------------------------------------------------------
# Captured for 32 slots; 16 serve by default: the card's 8.48M pure-VRAM KV tokens (at C=32;
# more at C=16) hold sixteen conversations at Pi's 400K cap (6.40M) with >2.1M headroom for prefix
# snapshots, and give ARTEX 4 tasks at once (3 workers each). MTP 7 is the card's; Flare 0.8.0's
# CLI has no adaptive-verification flags (the core's own speculation settings apply).
TRELLISMX_CORE_SLOTS=32
TRELLISMX_DEFAULT_CONCURRENCY=16
TRELLISMX_CARD_ARGS=(
  --mtp-draft-tokens 7
  --kv-cache-limit memory
)

# --- the profile -----------------------------------------------------------------
TRELLISMX_MODEL_NAME="DeepSeek-V4.1-Flash-1214 BVT v4.1"
TRELLISMX_CONTAINER="ds41-1214-flash-trellismx-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-trellismx-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-trellismx"
TRELLISMX_BOOT_RECEIPT_NAME="trellismx-1214-boot-receipt.txt"
TRELLISMX_PACKAGE_RECEIPT_NAME="trellismx-1214-package.txt"
# Its own dataset (machines/desktop/disks.nix, models/ds41/trellismx-1214), 16K records with
# primarycache=all: Flare reads the Engram tables at random while decoding, so 16K blocks keep
# random reads fast and avoid 1M-record read amplification.
TRELLISMX_DEFAULT_ROOT="/models/ds41/trellismx-1214"
