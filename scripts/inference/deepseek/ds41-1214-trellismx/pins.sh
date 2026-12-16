# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for the DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw Flare package (gb202, TP2): the 1017
# package's successor (deepseek/ds41-trellismx), from the same publisher, signed with the same key
# and verified by them on the same unmodified Flare 0.7.4 runtime. So this file sources the 1017
# pins and overrides only what differs: the package (repo, revision, manifest, sizes, core) and
# the names and root that keep the two profiles apart on one host. The runtime image, the trust
# pins, the card's serving arguments, the host budgets and the pure functions are the 1017 file's.
#
# This revision is the publisher's CALIBRATED PRE-QAD release (5-pass Cholesky-GPTQ, no QAD yet):
# KLD 0.126 (2K) / 0.133 (8K) against native 1214 MXFP4, per the card. A 201M-token QAD-v5
# refresh is training and "will update gb202 in place": re-pin REVISION, regenerate
# package.manifest, and the download fetches only the files that changed.
SCRIPT_DIR_1214_TMX="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_TMX/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# gb202 as it stood at 2026-12-16T04:00Z ("Release DeepSeek-V4.1-Flash-1214 Hybrid TrellisMX
# 2.35bpw unified gb202 core v3 (gb202-tp1+tp2-202612160237) — fixes C>=2 verify pack RAW + C=1 mHC
# wait_pdl=False WAR + FI #540/#548"). `main` holds only the card. The publisher squashed gb202 to
# this one commit: core v2 (078e3862, served 2026-12-15/16) is gone from the Hub. v3 is the same
# weights (132 files byte-identical) with a rebuilt core: the signed model.safetensors and each
# rank's graphs, kernels and initial-state (runbook, "Verified against the publisher").
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE"
TRELLISMX_REVISION="27ad8d125ca8a6641f1b10037323bb6db2f9190c"
# The same TP2 closure patterns as 1017 (sourced): they select 144 of the revision's 168 files.
# package.manifest: the LFS objects' own sha256 from the Hub API, and for the 5 small git files a
# sha256 of the content fetched at this revision, its git blob id checked against the API.
TRELLISMX_MANIFEST_SHA256="310e7664dc92725664f096e90155d487d746b232e043c05bfe48ee3af976d4ea"
TRELLISMX_FILES=144
TRELLISMX_BYTES=386372792279 # 359.84 GiB of the revision's 370.11 GiB
# The signed core; publisher.json hashes to the 1017 pin (TRELLISMX_PUBLISHER_KEYS_SHA256,
# sourced): the same key signs both.
TRELLISMX_CORE_SHA256="6c8bb22b6adac3031f8330d8061a3fcfcaa49219fd3ba1424a692c2427c03fa2"

# --- the profile -----------------------------------------------------------------
TRELLISMX_CONTAINER="ds41-1214-flash-trellismx-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-trellismx-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-trellismx"
TRELLISMX_BOOT_RECEIPT_NAME="trellismx-1214-boot-receipt.txt"
# On the pool, not the second NVMe: the 1017 package (360 GiB) and 1214's Checkpoint and Engram
# copy fill /models/nvme2. Its own dataset (machines/desktop/disks.nix, models/ds41/trellismx-1214):
# Flare reads the Engram tables at random while decoding, and under models/ds41's 1M records with
# no data caching that held decode to ~148 tok/s (2026-12-16); the tables there are in 16K blocks.
TRELLISMX_DEFAULT_ROOT="/models/ds41/trellismx-1214"
