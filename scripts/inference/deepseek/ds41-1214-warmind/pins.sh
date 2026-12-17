# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for jcartu's WARMIND-1214 TrellisMX 2.35 bpw DUO Flare package (gb202, TP2): the same
# DeepSeek-V4.1-Flash-1214 TrellisMX weights and Engram tables as deepseek/ds41-1214-trellismx
# (119 of the closure's 142 files byte-identical to core v3), re-exported for Flare 0.7.5 with a
# per-request steering vector ("DUO"). A request without `core_parameters`, or with
# `"core_parameters": {"steering_scale": 0.0}`, is bit-exact stock 1214 per the card; 1.0 is
# WARMIND-1214. One package, one served id, both models.
#
# Like 1214's, this file sources the 1017 pins (the pure functions, the closure patterns, the
# card's serving arguments, the host budgets) and overrides what differs. More differs here: the
# package, the publisher and its key, and the runtime image (0.7.5, with the card's
# CUDA_DEVICE_MAX_CONNECTIONS=32), besides the names and root.
#
# Runbook: scripts/inference/runbooks/ds41-1214-warmind-flare-runbook-2026-12-17.md
SCRIPT_DIR_1214_WARMIND="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_WARMIND/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# main and gb202 at 2026-12-17T07:47:37Z ("Release WARMIND-1214 TrellisMX 2.35 bpw DUO v2.0
# (Unified TP=2 + TP=2-pool + TP=1-pool LCM=2 on Flare v0.7.5)"). v1.0 (Flare 0.7.4) stays at
# ba3a345e73b9. Unlike Local Inference Lab's repos, main holds the package itself.
TRELLISMX_REPO="jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202"
TRELLISMX_REVISION="0637088acbde4dcf5a3e17bb2c9d6d44964b94c5"
# The 1017 closure patterns (sourced) select 142 of the revision's 171 files: no config.json
# or LICENSE in this repo; SHA256SUMS and the card's assets/ are left out.
# package.manifest: the LFS objects' own sha256 from the Hub API, and for the 3 small git files
# (.gitattributes, README.md, publisher.json) a sha256 of the content fetched at this revision,
# its git blob id checked against the API (2026-12-17).
TRELLISMX_MANIFEST_SHA256="fb70564ce701f6d00c7ace80377689e35bfacc69d736c2a933c2b177c6ce86a0"
TRELLISMX_FILES=142
TRELLISMX_BYTES=386346222684 # 359.81 GiB of the revision's 370.04 GiB; 7.45 GiB not in core v3
TRELLISMX_CORE_SHA256="2ed9014baef30f2840d61ee96188f1d99f30b69dd0dd0fc73cb536ba4ff5f895"
TRELLISMX_PUBLISHER_KEYS_SHA256="6b82796c5293cda2f2e7e0fea4eb791bceaefd2271554c173aa5e735ec7acee1"

# --- trust -----------------------------------------------------------------------
# publisher.json at this revision: name LocalInferenceLab, namespace jcartu, one ed25519 key.
# The fingerprint (sha256 of the key) is the one the card publishes. Not yet checked against
# the runtime offline the way 1017's pair was: the first preflight launch is that check.
TRELLISMX_PUBLISHER="jcartu"
TRELLISMX_SIGNING_PUBLIC_KEY="f2662bb959d872da15e0ff7ade8ac439caab290f47351a4e5add1abb24af1469"
TRELLISMX_SIGNING_KEY_FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"

# --- the runtime image -----------------------------------------------------------
# Local Inference Lab's published Flare 0.7.5 (`flare:0.7.5`, also `flare:release` on
# 2026-12-17), by digest; its labels name version 0.7.5 and hyperflare-inference a8f43fb9,
# built 2026-12-16T02:05:04Z. A separate tag from 1214's 0.7.4 image, so both stay built.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.5"
TRELLISMX_FLARE_REVISION="a8f43fb90b323970912f578ec298d5910bc25878"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
# The card: "Set CUDA_DEVICE_MAX_CONNECTIONS=32 on SM120 multi-GPU systems."
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_MAX_CONNECTIONS=32)

# --- the profile -----------------------------------------------------------------
TRELLISMX_CONTAINER="ds41-1214-flash-warmind-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-warmind-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-warmind"
TRELLISMX_BOOT_RECEIPT_NAME="warmind-1214-boot-receipt.txt"
# Its own dataset on the pool (machines/desktop/disks.nix, models/ds41/warmind-1214), tuned
# like trellismx-1214's for the Engram tables Flare reads at random. On desktop it starts as a
# clone of trellismx-1214 (seed-ds41-1214-warmind.sh), so the downloader fetches only 7.45 GiB.
TRELLISMX_DEFAULT_ROOT="/models/ds41/warmind-1214"
