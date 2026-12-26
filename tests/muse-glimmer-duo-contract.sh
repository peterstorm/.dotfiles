#!/usr/bin/env bash
# Static contract for the Glimmer DUO Flare profile (scripts/inference/meta/muse-glimmer-duo/): the
# one-card DUO contract (tests/lib/one-card-duo-contract.sh) on this package's pins.
# shellcheck disable=SC2034 # read by the contract sourced below
set -euo pipefail

PRIMARY=glimmer
NAME="Glimmer"
VENDOR=meta
LABEL=muse-glimmer-duo
# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="jcartu/WARMIND-Muse-Glimmer-1.5-30B-NVFP4-DUO-FLARE-gb202"
REVISION="4d34faf63da9441ff2b6a2d205ab24aa7d3da481"
CORE_SHA256="abeb2ba71f21766e6afc78c3f305d85f61a675d7137ca6a3854ad53c203862ba"
CONTAINER="muse-glimmer-duo-tp1"
SERVED="muse-glimmer-1.5-30b-duo-tp1"
ALIAS="warmind-glimmer-30b-duo-tp1"
KV_TOKENS=11591680 # the card's, at 16 slots
RUNBOOK_NAME="muse-glimmer-duo-flare-runbook-2026-12-26.md"

# shellcheck source=tests/lib/one-card-duo-contract.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/one-card-duo-contract.sh"
