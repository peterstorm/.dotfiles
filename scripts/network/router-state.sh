#!/usr/bin/env bash
# Run the router desired-state tool from a checkout: decrypts the router logins and Wi-Fi PSKs from sops into
# this process's environment only (never argv, never a file), then runs scripts/network/router-state/main.ts.
#
#   scripts/network/router-state.sh check              # whichever router answers
#   scripts/network/router-state.sh plan 3bredband     # what apply would send, secrets masked
#   scripts/network/router-state.sh apply freebritney  # after moving back to the old router
#
# Needs a sops key that opens secrets/hosts/desktop/ (the peterstorm key or the desktop's host key).
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
get() { sops -d --extract "[\"$2\"]" "$root/secrets/hosts/desktop/$1"; }

NR5111_USER=$(get router.yaml nr5111_user)
NR5111_PASSWORD=$(get router.yaml nr5111_admin_password)
EX3600_USER=$(get router.yaml ex3600_user)
EX3600_PASSWORD=$(get router.yaml ex3600_admin_password)
BREDBAND_PSK=$(get wifi.yaml bredband-psk)
FREEBRITNEY_PSK=$(get wifi.yaml freebritney-psk)
export NR5111_USER NR5111_PASSWORD EX3600_USER EX3600_PASSWORD BREDBAND_PSK FREEBRITNEY_PSK

exec bun "$root/scripts/network/router-state/main.ts" "$@"
