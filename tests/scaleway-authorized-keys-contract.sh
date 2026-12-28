#!/bin/sh
# Contract for machines/scaleway/authorized_keys.txt: the chatbot's node trusts no machine that runs an
# agent. reclaw (prompt-injectable) runs on the homelab as the user who owns its ssh key, and that key
# also opens the desktop, so neither machine's key may open the node, under any label. Both places
# that install keys (the flake host and Terraform's project keys) must read this list, not the shared one.
set -eu

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
SHARED=${SHARED_KEYS:-$ROOT/authorized_keys.txt}
NODE=${NODE_KEYS:-$ROOT/machines/scaleway/authorized_keys.txt}

fail() { echo "FAIL: $*" >&2; exit 1; }
lines() { grep -vE '^[[:space:]]*(#|$)' "$@"; }
# The key anywhere on a line: options may stand before it (`restrict,pty ssh-ed25519 AAAA...`).
opens() { lines | grep -qF "$1"; } # opens KEY: does the list on stdin hold it
echo 'from="10.0.0.1",restrict ssh-ed25519 AAAAfixture homelab' | opens AAAAfixture || fail "a key behind options is not seen"

[ -n "$(lines "$NODE")" ] || fail "no keys in $NODE: nobody could log in"
for label in homelab desktop; do
  key=$(awk -v l="$label" '$3 == l { print $2 }' "$SHARED")
  [ -n "$key" ] || fail "no key labelled '$label' in $SHARED: this check would pass without checking anything"
  if opens "$key" <"$NODE"; then fail "the $label key opens the Scaleway node"; fi
done

# The Mac installs the node, with a key made for it alone (README, "Who can log in"). The list once held a
# key the Mac no longer had, which nothing noticed: the installer would have been refused.
lines "$NODE" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+ hansen142-corp-mac->scaleway$' \
  || fail "$NODE lacks the Mac's dedicated key (comment hansen142-corp-mac->scaleway)"

grep -q 'machines/scaleway/authorized_keys.txt' "$ROOT/k8s/terraform-scaleway/server.tf" || fail "server.tf does not use the node's key list"
# Scaleway's image rebuilds root's authorized_keys from the project's keys at every boot, so a list that only
# cloud-init writes lets nobody in (found on the first instance, 2026-12-28).
tr -s ' ' <"$ROOT/k8s/terraform-scaleway/server.tf" | awk '
  /^resource "scaleway_iam_ssh_key" "operator"/ { on = 1 }
  on && /for_each = .*local\.authorized_keys/ { keys = 1 }
  on && /^}/ { on = 0 }
  /depends_on = \[scaleway_iam_ssh_key\.operator\]/ { first = 1 }
  END { exit !(keys && first) }' \
  || fail "server.tf does not register the node's keys with the project before it makes the server"
awk '/scaleway = host.mkHost/ { on = 1 } on && /ssh_keys/ { print; exit }' "$ROOT/flake.nix" \
  | grep -q 'machines/scaleway/authorized_keys.txt' || fail "flake .#scaleway does not use the node's key list"
echo "PASS: scaleway authorized keys contract"
