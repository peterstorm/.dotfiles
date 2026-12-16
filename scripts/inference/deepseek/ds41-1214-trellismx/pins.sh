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
# gb202 as it stood at 2026-12-15T12:29Z ("Release DeepSeek-V4.1-Flash-1214 Hybrid TrellisMX
# 2.35bpw unified gb202 core v2 (gb202-tp1+tp2-202612151118)"). `main` holds only the card.
TRELLISMX_REPO="local-inference-lab/DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE"
TRELLISMX_REVISION="078e3862ade5e1821d2360f6a78f67783ea3f78a"
# The same TP2 closure patterns as 1017 (sourced): they select 144 of the revision's 168 files.
# package.manifest: the LFS objects' own sha256 from the Hub API, and for the 5 small git files a
# sha256 taken on 2026-12-15 (each size checked against the API).
TRELLISMX_MANIFEST_SHA256="8056fc2954deead3f6d0093af1aa72d1999fac706d7692da9411ec299467259a"
TRELLISMX_FILES=144
TRELLISMX_BYTES=386373068175 # 359.84 GiB of the revision's 370.11 GiB
# The signed core; publisher.json hashes to the 1017 pin (TRELLISMX_PUBLISHER_KEYS_SHA256,
# sourced): the same key signs both.
TRELLISMX_CORE_SHA256="9d65f121de26c7b5d02d9aba73e33dd40db03eb7575586d48be50c78799b9c0f"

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
