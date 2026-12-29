#!/bin/sh
# Print the filename of the headless systemd-boot entry for a NixOS generation.
#
# The unattended boot is the newest generation's headless entry. Entry files
# are named by hash and the graphical specialisation's entry carries the same
# generation, told apart only by its title, so picking the headless one is a decision of its own, and a
# wrong pick silently changes what boots. It lives here, apart from its caller
# (scripts/boot-default-headless.sh), so tests/boot-default-headless-contract.sh can
# exercise it against fixture entry directories.
#
#   boot-pin-entry.sh GENERATION [ENTRY_DIR]
#
# Prints the entry filename (e.g. nixos-eece903d….conf) and exits 0 on a match,
# exits 1 when that generation has no headless entry, exits 2 on a malformed
# invocation or a missing entry directory.
set -eu

gen=${1:-}
dir=${2:-/boot/loader/entries}

case "$gen" in
  '' | *[!0-9]*)
    echo "usage: boot-pin-entry.sh GENERATION [ENTRY_DIR]" >&2
    exit 2
    ;;
esac

[ -d "$dir" ] || {
  echo "no systemd-boot entry directory: $dir" >&2
  exit 2
}

for entry in "$dir"/*.conf; do
  [ -f "$entry" ] || continue
  # First match only, without `| head`: under pipefail (the Nix-packaged copy)
  # an early-closing head can SIGPIPE sed and fail the whole selection.
  # The specialisation's title reads "NixOS (graphical) (Generation N …".
  title=$(sed -n '/^title /{s///p;q;}' "$entry")
  case "$title" in
    "NixOS (Generation $gen "*) basename "$entry"; exit 0 ;;
  esac
done

exit 1
