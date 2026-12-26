# shellcheck shell=bash
# shellcheck disable=SC2034 # the values are read by the scripts that source this
# What jcartu's DUO packages share (WARMIND-1214, NemoChonk Nano-95B, Muse-Glimmer-1.5-30B): the
# publisher's key and the Flare runtime. Each DUO's pins.sh sources this in place of the 1017 pins,
# which it sources itself, and then pins its own package, serving arguments and names. A core that
# needs another Flare overrides the runtime there; the DUO contracts compare the three.
# shellcheck source=scripts/inference/deepseek/ds41-trellismx/pins.sh
source "$(dirname "${BASH_SOURCE[0]}")/pins.sh"

# --- trust -----------------------------------------------------------------------
# The fingerprint is the sha256 of the public key; every card names the same one, and publisher.json
# is byte-identical in every package.
TRELLISMX_PUBLISHER="jcartu"
TRELLISMX_SIGNING_PUBLIC_KEY="f2662bb959d872da15e0ff7ade8ac439caab290f47351a4e5add1abb24af1469"
TRELLISMX_SIGNING_KEY_FINGERPRINT="52bdd3a8dc62a31049a3bb038437e9857678e022f5d02ecc8795ee467cc3bdb8"
TRELLISMX_PUBLISHER_KEYS_SHA256="6b82796c5293cda2f2e7e0fea4eb791bceaefd2271554c173aa5e735ec7acee1"

# --- the runtime image -----------------------------------------------------------
# The WARMIND-1214 v4.0 card requires Flare 0.7.9+ and, like Glimmer's, was measured on 0.7.9; Nano's
# was measured on 0.7.7 and names no newer minimum. So one 0.7.9 image serves all three. Local
# Inference Lab has not published one (their release tag is still 0.7.5), so: their 0.7.5 image as
# the base, with NVIDIA/hyperflare-inference v0.7.9's released Linux binary in place of its flare
# (Dockerfile.flare-binary). The tarball's sha256 is the release asset's published digest; v0.7.9 is
# commit 1eb3ad45.
TRELLISMX_FLARE_IMAGE="ghcr.io/local-inference-lab/flare@sha256:9316fad2cf120d8993bd8d33f7f0aaf1ab893235866dbb65d57b1dd03c1e86b1"
TRELLISMX_FLARE_VERSION="0.7.9"
TRELLISMX_FLARE_REVISION="1eb3ad4557466162a463270542217440d2ac24da"
TRELLISMX_DOCKERFILE="Dockerfile.flare-binary"
TRELLISMX_FLARE_BINARY_URL="https://github.com/NVIDIA/hyperflare-inference/releases/download/v0.7.9/flare-linux-amd64.tgz"
TRELLISMX_FLARE_BINARY_SHA256="e6cbc172f0b5640fe3ca4b87f63093a43e59a91551f52b12be70df027c5903d4"
TRELLISMX_IMAGE="peterstorm/flare-ds41-trellismx:flare-${TRELLISMX_FLARE_VERSION}-${TRELLISMX_FLARE_IMAGE: -64:12}"
