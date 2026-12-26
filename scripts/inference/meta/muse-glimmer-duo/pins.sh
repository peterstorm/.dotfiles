# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for jcartu's WARMIND Muse-Glimmer-1.5-30B NVFP4 DUO Flare package (the pro6000-multimodal
# revision, gb202), served on ONE of desktop's two cards: meta-models/Muse-Glimmer-1.5-30B-NVFP4
# (dense, 29.6B with its vision encoder, text and images, 1M context; Meta's own QAD weights) with
# WARMIND's steering in one signed core. A request without `core_parameters.steering_scale` (or
# with 0.0) is stock Glimmer; 1.0 is WARMIND. Served as the `glimmer` primary on :8000 (stock by
# default: no --core-parameter here) and, through warmind-duo-proxy on :8002
# (machines/desktop/warmind-duo-proxy.nix), as `glimmer-warmind`.
# Runbook: runbooks/muse-glimmer-duo-flare-runbook-2026-12-26.md.
#
# Like Nano's, this file sources the shared Flare pins (the pure functions, the host budgets) and
# overrides what differs.
SCRIPT_DIR_GLIMMER_DUO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_GLIMMER_DUO/../../deepseek/ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# The pro6000-multimodal branch at 2026-12-25T23:44:16Z: 1M context, vision, 16 slots, for a 96 GB
# card. main is the text-only, 8-slot build for a 32 GB one. Left out: the pictures, and config.json,
# which is for the Hub's catalog.
TRELLISMX_REPO="jcartu/WARMIND-Muse-Glimmer-1.5-30B-NVFP4-DUO-FLARE-gb202"
TRELLISMX_REVISION="4d34faf63da9441ff2b6a2d205ab24aa7d3da481"
TRELLISMX_DEPLOYMENT="gb202-tp1"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes README.md publisher.json model.safetensors
  'weights/layer-*' weights/misc.safetensors "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest: every closure file as `sha256 size path`, from the Hub API at this revision:
# the LFS objects' own sha256, and for the 3 small git files a sha256 of the content fetched
# there, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="66a1111698182b97cf6c962270458c54789b0695e41bc105e303660b10b2c632"
TRELLISMX_FILES=60
TRELLISMX_BYTES=21335108587 # 19.87 GiB
# The card prints the same core sha256.
TRELLISMX_CORE_SHA256="abeb2ba71f21766e6afc78c3f305d85f61a675d7137ca6a3854ad53c203862ba"
# publisher.json is byte-identical to jcartu's other DUO packages': one key.
TRELLISMX_PUBLISHER_KEYS_SHA256="6b82796c5293cda2f2e7e0fea4eb791bceaefd2271554c173aa5e735ec7acee1"

# --- trust -----------------------------------------------------------------------
# The fingerprint is the sha256 of the public key; the card names the same one.
TRELLISMX_PUBLISHER="jcartu"
TRELLISMX_SIGNING_PUBLIC_KEY="f2662bb959d872da15e0ff7ade8ac439caab290f47351a4e5add1abb24af1469"
TRELLISMX_SIGNING_KEY_FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"

# --- the runtime image -----------------------------------------------------------
# The DS4.1 DUO's image (its pins.sh says how it is built and why), as for Nano: the card was
# measured on this Flare version.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.9"
TRELLISMX_FLARE_REVISION="1eb3ad4557466162a463270542217440d2ac24da"
TRELLISMX_DOCKERFILE="Dockerfile.flare-binary"
TRELLISMX_FLARE_BINARY_URL="https://github.com/NVIDIA/hyperflare-inference/releases/download/v0.7.9/flare-linux-amd64.tgz"
TRELLISMX_FLARE_BINARY_SHA256="e6cbc172f0b5640fe3ca4b87f63093a43e59a91551f52b12be70df027c5903d4"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"

# --- serving ---------------------------------------------------------------------
# One card, GPU 0 in nvidia-smi's (PCI) order, which the runtime is told to count in too: GPU 1 is
# ComfyUI's (machines/desktop/comfyui.nix) and stays free.
TRELLISMX_GPUS="0"
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_ORDER=PCI_BUS_ID)
# Glimmer has no Engram tables, so no table storage and no row cache.
TRELLISMX_DEFAULT_TABLES="none"
# All 16 captured slots serve: the card's 11.59M KV tokens hold sixteen conversations at Pi's 400K
# cap (6.4M). Speculation is the core's own (DFlash-2, up to 15 tokens); the card passes none.
TRELLISMX_CORE_SLOTS=16
TRELLISMX_DEFAULT_CONCURRENCY=16
TRELLISMX_CARD_ARGS=(--kv-cache-limit memory)
TRELLISMX_SPECULATION="dflash2"

# --- the profile -----------------------------------------------------------------
# One container, two primaries (switch-primary.sh glimmer / glimmer-warmind).
TRELLISMX_MODEL_NAME="Muse-Glimmer-1.5-30B DUO"
TRELLISMX_CONTAINER="muse-glimmer-duo-tp1"
TRELLISMX_SERVED="muse-glimmer-1.5-30b-duo-tp1"
TRELLISMX_PROFILE_LABEL="muse-glimmer-duo"
TRELLISMX_BOOT_RECEIPT_NAME="glimmer-duo-boot-receipt.txt"
TRELLISMX_PACKAGE_RECEIPT_NAME="glimmer-duo-package.txt"
# A directory on rpool/models, not a dataset of its own: nothing here is read at random while serving.
TRELLISMX_DEFAULT_ROOT="/models/muse-glimmer/warmind-glimmer-duo"
