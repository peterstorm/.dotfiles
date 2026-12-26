#!/usr/bin/env bash
# Static contract for the Nano DUO Flare profile (scripts/inference/mistral/nemochonk-nano-duo/): the
# one-card DUO contract (tests/lib/one-card-duo-contract.sh) on this package's pins.
# shellcheck disable=SC2034 # read by the contract sourced below
set -euo pipefail

PRIMARY=nano
NAME="Nano"
VENDOR=mistral
LABEL=nemochonk-nano-duo
# The pins, restated: a re-pin is a deliberate edit of both files.
REPO="jcartu/WARMIND-NemoChonk-Nano-95B-DUO-FLARE-gb202"
REVISION="651bfadfc2feb1ad8bdfadfd8e16e8aae185ddd6"
CORE_SHA256="dbb439daac9aac671f46bcd46dcc6f2e707ed2d130f0e0c168c1bfe6ac5e8a67"
CONTAINER="nemochonk-nano-duo-tp1"
SERVED="nemochonk-nano-95b-duo-tp1"
ALIAS="warmind-nano-95b-duo-tp1"
KV_TOKENS=6905856 # the card's, at 16 slots
RUNBOOK_NAME="nemochonk-nano-duo-flare-runbook-2026-12-26.md"

# shellcheck source=tests/lib/one-card-duo-contract.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/one-card-duo-contract.sh"
