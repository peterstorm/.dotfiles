# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# Pins for jcartu's WARMIND-1214 BVT v3.3 PAIR8K 2.60 bpw DUO Flare package (v4.0, gb202): Festr's
# DeepSeek-V4.1-Flash-1214 PAIR8K QAD v2.2 weights with WARMIND's steering in one signed core.
# A request without `core_parameters.steering_scale` (or with 0.0) is stock 1214; 1.0 is
# WARMIND-1214. Served as the `duo` primary on :8000 (stock by default: no --core-parameter
# here) and, through warmind-duo-proxy on :8002 (machines/desktop/warmind-duo-proxy.nix), as
# `duo-warmind`. Runbook: runbooks/ds41-1214-duo-flare-runbook-2026-12-19.md, *v4.0*.
#
# v4.0 replaced the TrellisMX 2.65 bpw DUO v2.1 (2026-12-19 to 2026-12-25) behind the same names:
# the container, the served ids, the proxy and Pi's catalog ids say "DUO", not a bit width.
#
# Like 1214's, this file sources the 1017 pins (the pure functions, the host budgets) and
# overrides what differs: the package, the publisher (jcartu) and its key, the deployment, the
# card's serving arguments and slot count, the runtime (Flare 0.7.9 on Local Inference Lab's base
# image), the names and the root.
SCRIPT_DIR_1214_DUO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$SCRIPT_DIR_1214_DUO/../ds41-trellismx/pins.sh"

# --- the package -----------------------------------------------------------------
# main = gb202 = v4.0 at 2026-12-25T20:02:28Z. One core, one deployment: gb202-tp2-dcp2, 100 %
# resident, DCP=2 KV. The closure is the whole revision except the card's pictures (assets/).
TRELLISMX_REPO="jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.0-TP2-FLARE-gb202"
TRELLISMX_REVISION="5589ba8d87d90997a032cf9486b7ca4df353cc61"
TRELLISMX_DEPLOYMENT="gb202-tp2-dcp2"
TRELLISMX_CLOSURE_PATTERNS=(
  .gitattributes '*.md' publisher.json model.safetensors
  'weights/tp2/*' "deployments/$TRELLISMX_DEPLOYMENT/*"
)
# package.manifest: every closure file as `sha256 size path`, from the Hub API at this revision:
# the LFS objects' own sha256, and for the 3 small git files a sha256 of the content fetched
# there, its git blob id checked against the API. The 8 Engram files (188.83 GiB) are
# byte-identical to the 2.35 and 2.65 packages' (same sha256, other paths).
TRELLISMX_MANIFEST_SHA256="a06829ed79f5d4cef54fffb5dc89bc34cca28e5434498d93726ece5e4fff4839"
TRELLISMX_FILES=100
TRELLISMX_BYTES=402516833916 # 374.87 GiB
# The card prints the same core sha256.
TRELLISMX_CORE_SHA256="066b73618ab005898eb74d0a9a07594e7311de222f67a0b3defb9a3c70d587b9"
# publisher.json is byte-identical to jcartu's earlier DUO packages': one key.
TRELLISMX_PUBLISHER_KEYS_SHA256="6b82796c5293cda2f2e7e0fea4eb791bceaefd2271554c173aa5e735ec7acee1"

# --- trust -----------------------------------------------------------------------
# The fingerprint is the sha256 of the public key; the card names the same one.
TRELLISMX_PUBLISHER="jcartu"
TRELLISMX_SIGNING_PUBLIC_KEY="f2662bb959d872da15e0ff7ade8ac439caab290f47351a4e5add1abb24af1469"
TRELLISMX_SIGNING_KEY_FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"

# --- the runtime image -----------------------------------------------------------
# The card requires Flare 0.7.9+ and was measured on 0.7.9. Local Inference Lab has not published
# one (their release tag is still 0.7.5), so: their 0.7.5 image as the base, with
# NVIDIA/hyperflare-inference v0.7.9's released Linux binary in place of its flare
# (Dockerfile.flare-binary). The tarball's sha256 is the release asset's published digest;
# v0.7.9 is commit 1eb3ad45.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.9"
TRELLISMX_FLARE_REVISION="1eb3ad4557466162a463270542217440d2ac24da"
TRELLISMX_DOCKERFILE="Dockerfile.flare-binary"
TRELLISMX_FLARE_BINARY_URL="https://github.com/NVIDIA/hyperflare-inference/releases/download/v0.7.9/flare-linux-amd64.tgz"
TRELLISMX_FLARE_BINARY_SHA256="e6cbc172f0b5640fe3ca4b87f63093a43e59a91551f52b12be70df027c5903d4"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
# The card's quick start sets it.
TRELLISMX_RUNTIME_ENV=(CUDA_DEVICE_MAX_CONNECTIONS=32)

# --- serving ---------------------------------------------------------------------
# Captured for 16 slots; 8 serve, as for `deepseek`: the card's 4.49M KV tokens (at C=16) hold
# eight conversations at Pi's 400K cap (3.2M), not sixteen (6.4M). MTP 7 is the card's.
# 0.7.9's CLI has none of the adaptive-verification flags the earlier packages passed
# (`flare run --help`, 2026-12-25): the core's own speculation settings apply.
TRELLISMX_CORE_SLOTS=16
TRELLISMX_DEFAULT_CONCURRENCY=8
TRELLISMX_CARD_ARGS=(
  --mtp-draft-tokens 7
  --kv-cache-limit memory
)

# --- the profile -----------------------------------------------------------------
# One container, two primaries (switch-primary.sh duo / duo-warmind); these names are the ones
# switch-primary.sh, Pi's catalog and warmind-duo-proxy already use.
TRELLISMX_MODEL_NAME="WARMIND-1214 DUO"
TRELLISMX_CONTAINER="ds41-1214-flash-duo-tp2"
TRELLISMX_SERVED="deepseek-v4.1-flash-1214-duo-tp2"
TRELLISMX_PROFILE_LABEL="ds41-1214-duo"
TRELLISMX_BOOT_RECEIPT_NAME="duo-1214-boot-receipt.txt"
TRELLISMX_PACKAGE_RECEIPT_NAME="duo-1214-package.txt"
# Its own dataset (machines/desktop/disks.nix, models/ds41/warmind-1214-duo-v4), 16K records like
# the other packages whose Engram tables Flare reads at random.
TRELLISMX_DEFAULT_ROOT="/models/ds41/warmind-1214-duo-v4"
