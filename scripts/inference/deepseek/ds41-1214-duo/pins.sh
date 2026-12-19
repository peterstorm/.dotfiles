# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for jcartu's WARMIND-1214 TrellisMX 2.65 bpw DUO Flare package (v2.1, gb202): Festr's
# DeepSeek-V4.1-Flash-1214 2.65 bpw v7 QAD weights with WARMIND's steering in one signed core.
# A request without `core_parameters.steering_scale` (or with 0.0) is stock 2.65 v7; 1.0 is
# WARMIND-1214. Served as the `duo` primary on :8000 (stock by default: no --core-parameter
# here) and, through warmind-duo-proxy on :8002 (machines/desktop/warmind-duo-proxy.nix), as
# `duo-warmind`. Plan: docs/plans/2026-12-18-warmind-duo-switching.md.
#
# Like 1214's, this file sources the 1017 pins (the pure functions, the closure patterns' shape,
# the host budgets) and overrides what differs: the package, the publisher (jcartu) and its key,
# the deployment, the card's serving arguments and slot count, the runtime (Flare 0.7.7 on Local
# Inference Lab's base image), the names and the root.
SCRIPT_DIR_1214_DUO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_DUO/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# main = gb202 at 2026-12-19T02:46:05Z ("Add WARMIND-1214 TrellisMX 2.65 bpw DUO v2.1 README
# and 1600x900 telemetry charts"; the core landed one commit earlier, bae46bad). One unified core,
# four deployments over shared LCM=2 weights: gb202-tp2 and gb202-tp2-dcp2 (100 % resident,
# C=4), gb202-tp2-pool (76G VRAM / 24G RAM pool, C=32) and gb202-tp1-pool. The closure is the
# three TP2 deployments (156 files, 376.75 GiB), not TP1.
TRELLISMX_REPO="jcartu/WARMIND-1214-TrellisMX-2.65bpw-DUO-FLARE-gb202"
TRELLISMX_REVISION="d752d4d196703987be06e3c56945b63750f101d4"
# DCP=2 KV pooling: 2.59M on-GPU KV against gb202-tp2's 1.50M, and the card's pick when GPU 0
# also drives a display (it does here: Xorg trims resident KV). Same weights, same C=4.
TRELLISMX_DEPLOYMENT="gb202-tp2-dcp2"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes '*.md' LICENSE '*.json' model.safetensors
  'weights/shared/*' 'weights/shard-00/*' 'weights/shard-01/*' 'weights/tp2/*'
  'deployments/gb202-tp2/*' 'deployments/gb202-tp2-dcp2/*' 'deployments/gb202-tp2-pool/*'
)
# package.manifest: every closure file as `sha256 size path`, hashed on desktop on 2026-12-19 by
# the download's verifier against the Hub's LFS sha256 (and git blob ids for small files): all
# 156 matched. The weight shards came from a ZFS clone of the verified 2.65 package
# (identical by sha256); the weights check is ~/.local/state/ds41/warmind-1214-duo/weights-vs-2.65.txt.
TRELLISMX_MANIFEST_SHA256="c25c11da16fc3113d6611d42b64601b30be6d6d241a7ef0f1d3cd83905b3a927"
TRELLISMX_FILES=156
TRELLISMX_BYTES=404531911214 # 376.75 GiB of the revision's 387.22 GiB
TRELLISMX_CORE_SHA256="2a7f977a1e21ef28d9bc21cdb3a9e82d11f840a01c211378bedacb20af67ef4b"
# publisher.json is byte-identical to the 2.35 DUO's (PR #77): jcartu's one key.
TRELLISMX_PUBLISHER_KEYS_SHA256="6b82796c5293cda2f2e7e0fea4eb791bceaefd2271554c173aa5e735ec7acee1"

# --- trust -----------------------------------------------------------------------
# The fingerprint is the sha256 of the public key, and the signed core names the same one
# (its manifest's signing-key field), checked 2026-12-19.
TRELLISMX_PUBLISHER="jcartu"
TRELLISMX_SIGNING_PUBLIC_KEY="f2662bb959d872da15e0ff7ade8ac439caab290f47351a4e5add1abb24af1469"
TRELLISMX_SIGNING_KEY_FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"

# --- the runtime image -----------------------------------------------------------
# The card requires Flare 0.7.7+. Local Inference Lab has not published a 0.7.7 image (their
# release tag is still 0.7.5), so: their 0.7.5 image as the base, with NVIDIA/hyperflare-inference
# v0.7.7's released Linux binary in place of its flare (Dockerfile.flare-binary). The tarball's
# sha256 is the release asset's published digest; v0.7.7 is commit 7af47681.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.7"
TRELLISMX_FLARE_REVISION="7af47681272586bf3d106b432e8cfc7f54444a2a"
TRELLISMX_DOCKERFILE="Dockerfile.flare-binary"
TRELLISMX_FLARE_BINARY_URL="https://github.com/NVIDIA/hyperflare-inference/releases/download/v0.7.7/flare-linux-amd64.tgz"
TRELLISMX_FLARE_BINARY_SHA256="7c7c167fb871d5d9b38ca0403ca40513526db21ad132f2e801ae74f2a099c844"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
# The card: "Set CUDA_DEVICE_MAX_CONNECTIONS=32 on 2x GPU SM120 systems."
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_MAX_CONNECTIONS=32)

# --- serving ---------------------------------------------------------------------
# v2.1's resident deployments are captured for C=4 (to fit 2x 96 GB with zero offload); v2.2 is
# announced on the same weight files to restore C=16. The card's resident command, as far as
# released Flare 0.7.7 takes it: MTP 7 with adaptive verification. The card also passes
# --mtp-max-verification-token-budget 32 and --mtp-adaptive-verification-alpha 1.0, which 0.7.7's
# CLI no longer accepts ("unexpected argument" at the first launch, 2026-12-19; the switch rolled
# back): there they come from the core's own settings.
TRELLISMX_CORE_SLOTS=4
TRELLISMX_DEFAULT_CONCURRENCY=4
TRELLISMX_CARD_ARGS=(
  --mtp-draft-tokens 7
  --mtp-adaptive-verification
  --kv-cache-limit memory
)

# --- the profile -----------------------------------------------------------------
# One container, two primaries (switch-primary.sh duo / duo-warmind); these names are the ones
# switch-primary.sh, Pi's catalog and warmind-duo-proxy already use.
TRELLISMX_CONTAINER="ds41-1214-flash-duo-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-duo-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-duo"
TRELLISMX_BOOT_RECEIPT_NAME="duo-1214-boot-receipt.txt"
# Its own dataset (machines/desktop/disks.nix, models/ds41/warmind-1214-duo): a ZFS clone of
# trellismx-1214-265@duo-seed-2026-12-19, 16K records like the other TrellisMX packages.
TRELLISMX_DEFAULT_ROOT="/models/ds41/warmind-1214-duo"
