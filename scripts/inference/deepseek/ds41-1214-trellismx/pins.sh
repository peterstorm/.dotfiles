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
# gb202 as it stood at 2026-12-31T19:57:14Z ("Upgrade gb202 C=32 core to single-launch
# Bvt33DecodeLayerKernel megakernel (gb202-tp2-202612311813: 497/705 tok/s coding, 2,153 C=32,
# 8.55M KV, 1.7s graph upload, OOD-15 0.02711)"). One core, one deployment: gb202-tp2-dcp2, 100 %
# resident, DCP=2 KV, vision (image_concurrency=4). The closure is the whole revision except the
# card's SVG charts (assets/). The 8 Engram files (188.83 GiB) are byte-identical to the retired
# 2.35 package's and the 2.60 DUO package's (same sha256, cloned on ZFS).
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE"
TRELLISMX_REVISION="75f397ead6739f45347608f4ae474f272d89bfa2"
TRELLISMX_DEPLOYMENT="gb202-tp2-dcp2"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes '*.md' LICENSE '*.json' model.safetensors
  'weights/tp2/*' "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest: every closure file as `sha256 size path`, from the Hub API at this revision:
# the LFS objects' own sha256, and for the 5 small git files a sha256 of the content fetched at
# this revision, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="fff2adda0fc6d847ba70d36f1e5698a29ae355579138e8afc1f15e2a01a12327"
TRELLISMX_FILES=104
TRELLISMX_BYTES=399708094450 # 372.26 GiB (all 104 runtime files; drops 3 card SVGs under assets/)
# The signed core; publisher.json hashes to the 1017 pin (TRELLISMX_PUBLISHER_KEYS_SHA256,
# sourced): Local Inference Lab's same signing key signs both.
TRELLISMX_CORE_SHA256="ec035d35b944d6d858a70700292a5b27016aff58f6b87260416f4b7770056ee5"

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
# Captured for 32 slots; 16 serve by default: the card's 8.55M pure-VRAM KV tokens (at C=32;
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
