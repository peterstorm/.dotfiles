# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for jcartu's WARMIND NemoChonk Nano-95B DUO Flare package (v3.5.1, gb202), served on ONE
# of desktop's two cards: mistralai/NemoChonk-Nano-95B-A7B-Preview (Mistral 5 Nano: 95.2B total,
# 6.7B active, text and images, 1M context) with WARMIND's steering in one signed core. A request
# without `core_parameters.steering_scale` (or with 0.0) is stock Nano; 1.0 is WARMIND. Served as
# the `nano` primary on :8000 (stock by default: no --core-parameter here) and, through
# warmind-duo-proxy on :8002 (machines/desktop/warmind-duo-proxy.nix), as `nano-warmind`.
# Runbook: runbooks/nemochonk-nano-duo-flare-runbook-2026-12-26.md.
#
# Like the DS4.1 DUO's, this file sources what jcartu's DUO packages share (jcartu-duo-pins.sh) and
# pins what is its own. New here: one GPU, and no Engram tables.
SCRIPT_DIR_NANO_DUO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/jcartu-duo-pins.sh
source "$SCRIPT_DIR_NANO_DUO/../../deepseek/ds41-trellismx/jcartu-duo-pins.sh"

# --- the package -----------------------------------------------------------------
# main at 2026-12-23T19:09:39Z: v3.5.1's files (the gb202 and v3.5.1 refs) with a newer card.
# One signed core holds two deployments; this profile serves the one-card gb202-tp1 and downloads
# only its closure, not weights/tp2 or deployments/gb202-tp2 (58.77 GiB) or the pictures.
TRELLISMX_REPO="jcartu/WARMIND-NemoChonk-Nano-95B-DUO-FLARE-gb202"
TRELLISMX_REVISION="651bfadfc2feb1ad8bdfadfd8e16e8aae185ddd6"
TRELLISMX_DEPLOYMENT="gb202-tp1"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes README.md publisher.json model.safetensors
  'weights/layer-*' weights/misc.safetensors "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest: every closure file as `sha256 size path`, from the Hub API at this revision:
# the LFS objects' own sha256, and for the 3 small git files a sha256 of the content fetched
# there, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="861af22954acf764ef0e2b71b699c1b82846d940723f4754295d681bfdba621e"
TRELLISMX_FILES=48
TRELLISMX_BYTES=61086908032 # 56.89 GiB, the card's own figure for gb202-tp1
# The card prints the same core sha256.
TRELLISMX_CORE_SHA256="dbb439daac9aac671f46bcd46dcc6f2e707ed2d130f0e0c168c1bfe6ac5e8a67"

# --- serving ---------------------------------------------------------------------
# One card, GPU 0 in nvidia-smi's (PCI) order, which the runtime is told to count in too: GPU 1 is
# ComfyUI's (machines/desktop/comfyui.nix) and stays free.
TRELLISMX_GPUS="0"
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_ORDER=PCI_BUS_ID)
# Nano has no Engram tables, so no table storage and no row cache.
TRELLISMX_DEFAULT_TABLES="none"
# All 16 captured slots serve: 6.91M KV tokens (the card's, and desktop's, at C=16) hold sixteen
# conversations at Pi's 400K cap (6.4M). Speculation is the core's own setting; the card passes none.
TRELLISMX_CORE_SLOTS=16
TRELLISMX_DEFAULT_CONCURRENCY=16
TRELLISMX_CARD_ARGS=(--kv-cache-limit memory)
TRELLISMX_SPECULATION="mtp"

# --- the profile -----------------------------------------------------------------
# One container, two primaries (switch-primary.sh nano / nano-warmind).
TRELLISMX_MODEL_NAME="NemoChonk-Nano-95B DUO"
TRELLISMX_CONTAINER="nemochonk-nano-duo-tp1"
TRELLISMX_SERVED="nemochonk-nano-95b-duo-tp1"
TRELLISMX_PROFILE_LABEL="nemochonk-nano-duo"
TRELLISMX_BOOT_RECEIPT_NAME="nano-duo-boot-receipt.txt"
TRELLISMX_PACKAGE_RECEIPT_NAME="nano-duo-package.txt"
# A directory on rpool/models, not a dataset of its own: nothing here is read at random while
# serving (no Engram), so the pool's default record size is right.
TRELLISMX_DEFAULT_ROOT="/models/nemochonk/warmind-nano-duo"
