#!/usr/bin/env bash
# Runs the built expiry script on throwaway profiles: old generations go, recent
# ones and the one in use stay, and a second run changes nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "FAIL: $*" >&2; exit 1; }

unit=$(nix build --no-link --print-out-paths \
  '.#nixosConfigurations.homelab.config.systemd.units."expire-user-nix-generations.service".unit')
start=$(sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' "$unit"/expire-user-nix-generations.service)
for user in homelab peterstorm; do
  grep -q "/home/$user/.local/state/nix/profiles" "$start" || fail "$user is not covered"
done
expire=$(grep -oE '/nix/store/[^ ]*/bin/expire-user-nix-generations' "$start" | sort -u)

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
target=$(readlink -f /run/current-system)
generation() { # profile, number, age in days
  ln -s "$target" "$dir/$1-$2-link"
  touch -h -d "$3 days ago" "$dir/$1-$2-link"
}
expect() { # profile, remaining links
  got=$(cd "$dir" && echo "$1"-*-link)
  [ "$got" = "$2" ] || fail "$1 kept: $got (wanted: $2)"
}

generation profile 1 60
generation profile 2 40
generation profile 3 5
generation profile 4 1
ln -s profile-4-link "$dir/profile"
generation home-manager 1 300 # old, but in use
ln -s home-manager-1-link "$dir/home-manager"

for _ in first second; do
  "$expire" 10d "$dir"
  # Generation 2 stays: it was the active one 10 days ago.
  expect profile "profile-2-link profile-3-link profile-4-link"
  expect home-manager "home-manager-1-link"
done
echo PASS
