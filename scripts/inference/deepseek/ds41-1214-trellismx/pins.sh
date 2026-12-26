# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for the DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw Flare package (gb202, TP2): the 1017
# package's successor (deepseek/ds41-trellismx), from the same publisher, signed with the same key.
# So this file sources the 1017 pins and overrides only what differs: the package (repo, revision,
# manifest, sizes, core), the runtime image (core v4 targets Flare 0.7.5, 1017 stays on 0.7.4) and
# the names and root that keep the two profiles apart on one host. The trust pins, the card's
# serving arguments, the host budgets and the pure functions are the 1017 file's.
#
# This revision is the publisher's QAD release (core v4: 201.3M-token v5 two-wave hybrid QAD):
# KLD 0.1006 (2K) / 0.0995 (8K) against native 1214 MXFP4, per the card (pre-QAD core v3: 0.126 /
# 0.133). The experts and Engram tables are byte-identical to v3; QAD changed the non-expert
# weights (shared, per-TP and the shard groups 000-005) and the core.
SCRIPT_DIR_1214_TMX="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_TMX/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# gb202 as it stood at 2026-12-17T09:40Z ("Release v4 (201M-token v5 QAD + #481/#1166
# SharedPhysicalPool + Arch B DCP=2): gb202-tp1+tp2-202612170733"). `main` holds only the card. The
# publisher squashed gb202 to this one commit again: core v3 (27ad8d12, served 2026-12-16/17) and
# core v2 (078e3862) are gone from the Hub. Against v3's closure: 94 files (340.89 GiB: the expert
# extents and Engram tables) byte-identical, 41 changed (17.39 GiB), and weights/tp2/rank-{0,1}/
# group-009/010 (2.11 GiB) dropped. The revision also carries gb202-tp2-dcp2 (Arch B DCP=2, 22.28M
# KV), which needs the publisher's custom flare:0.7.5-lil-dcp image; this profile serves the
# non-DCP gb202-tp2 on stock 0.7.5, which the card verifies backward-compatible (card: 10.35M KV;
# measured here 2026-12-17: 10,300,672).
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE"
TRELLISMX_REVISION="41a528b85c6770efbc7ac4ad46d53ba7a280fc6c"
# The same TP2 closure patterns as 1017 (sourced): they select 140 of the revision's 163 files.
# package.manifest: the LFS objects' own sha256 from the Hub API, and for the 5 small git files a
# sha256 of the content fetched at this revision, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="6a0cb1b1bc4d7bfda59d62cd3c130183c0f6f26160e18bfbf59ca38417d25f05"
TRELLISMX_FILES=140
TRELLISMX_BYTES=384694961128 # 358.28 GiB of the revision's 368.72 GiB
# The signed core; publisher.json hashes to the 1017 pin (TRELLISMX_PUBLISHER_KEYS_SHA256,
# sourced): the same key signs both.
TRELLISMX_CORE_SHA256="9313f9315a7bcb6fdef4a14096d5caa8cc946146aec3fdad05da634df1fe97de"

# --- the runtime image -----------------------------------------------------------
# Core v4 is built for Flare 0.7.5: stock `flare:0.7.5` (= `release` on 2026-12-17), by digest,
# with the card's CUDA_DEVICE_MAX_CONNECTIONS=32.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.5"
TRELLISMX_FLARE_REVISION="a8f43fb90b323970912f578ec298d5910bc25878"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_MAX_CONNECTIONS=32)

# --- the profile -----------------------------------------------------------------
TRELLISMX_MODEL_NAME="DeepSeek-V4.1-Flash-1214 TrellisMX"
TRELLISMX_CONTAINER="ds41-1214-flash-trellismx-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-trellismx-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-trellismx"
TRELLISMX_BOOT_RECEIPT_NAME="trellismx-1214-boot-receipt.txt"
TRELLISMX_PACKAGE_RECEIPT_NAME="trellismx-1214-package.txt"
# On the pool, not the second NVMe: the 1017 package (360 GiB) and 1214's Checkpoint and Engram
# copy fill /models/nvme2. Its own dataset (machines/desktop/disks.nix, models/ds41/trellismx-1214):
# Flare reads the Engram tables at random while decoding, and under models/ds41's 1M records with
# no data caching that held decode to ~148 tok/s (2026-12-16); the tables there are in 16K blocks.
TRELLISMX_DEFAULT_ROOT="/models/ds41/trellismx-1214"
