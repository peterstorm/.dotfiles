#!/usr/bin/env bash
# Run the router desired-state tool from a checkout: decrypts every secret routers.json names (its `secrets`
# map: environment variable -> sops file and key under secrets/hosts/homelab/) into this process's environment
# only (never argv, never a file), then runs scripts/network/router-state/main.ts.
#
#   scripts/network/router-state.sh check                                   # whichever router is on
#   scripts/network/router-state.sh plan 3bredband                          # what apply would send, secrets masked
#   scripts/network/router-state.sh apply 3bredband                         # reservations, then each band
#   scripts/network/router-state.sh renumber 3bredband https://192.168.1.1  # the cutover onto the address plan
#
# Needs a sops key that opens secrets/hosts/homelab/ (the peterstorm key, or the homelab's host key).
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
main="$root/scripts/network/router-state/main.ts"

while read -r env file key; do
  if ! value=$(sops -d --extract "[\"$key\"]" "$root/secrets/hosts/homelab/$file"); then
    echo "router-state.sh: cannot open $key in secrets/hosts/homelab/$file (sealed there? a key that opens it?)" >&2
    exit 2
  fi
  export "$env=$value"
done < <(bun "$main" secrets)

exec bun "$main" "$@"
