#!/bin/sh
# Make the unattended boot the newest generation's headless entry.
#
# The desktop boots headless by default; the graphical specialisation is opt-in
# per boot. Two things move the default off that entry:
#
#   * an apply of the graphical specialisation (`--specialisation graphical`):
#     the systemd-boot builder writes loader.conf's `default` for whichever
#     toplevel it installed, so that apply makes the graphical entry the default;
#   * the persistent EFI variable LoaderEntryDefault (`bootctl set-default`, or
#     `d` in the boot menu), which outranks loader.conf and names ONE
#     generation's entry file. Left set, the machine keeps booting that
#     generation: 73 over 74 (2026-10-22), 75 over 76-78 (2026-11-08..12),
#     91 over 92 (2026-12-08, 91 still mounted the removed ZFS datasets).
#
# This script restores the one rule: loader.conf names the headless entry of
# the generation the system profile points at, and no EFI variable overrides
# it. It runs from the bootloader installer (boot.loader.systemd-boot.
# extraInstallCommands, so every apply path, not only system-apply.sh) and once
# per boot (so a `d` pressed in the menu lasts at most one boot).
#
#   boot-default-headless.sh ESP [GENERATION]
#
# GENERATION defaults to the one /nix/var/nix/profiles/system points at.
# BOOT_DEFAULT_EFIVAR overrides the EFI variable path (tests).
# Exits 0 when the default is in place (idempotent: an already-correct ESP is
# not rewritten), 1 when the generation has no headless entry or the state
# could not be established, 2 on a malformed invocation.
set -eu

esp=${1:-}
if [ -z "$esp" ]; then
  echo "usage: boot-default-headless.sh ESP [GENERATION]" >&2
  exit 2
fi
gen=${2:-$(readlink /nix/var/nix/profiles/system | sed -n 's/^system-\([0-9]*\)-link$/\1/p')}
efivar=${BOOT_DEFAULT_EFIVAR:-/sys/firmware/efi/efivars/LoaderEntryDefault-4a67b082-0a4c-41cf-b6c7-440b29bb8c4f}
conf=$esp/loader/loader.conf

if [ ! -f "$conf" ]; then
  echo "no loader.conf at $conf" >&2
  exit 1
fi

entry=$(boot-pin-entry.sh "$gen" "$esp/loader/entries") || {
  echo "no headless boot entry for generation '$gen' in $esp/loader/entries" >&2
  exit 1
}

# Pure: loader.conf's text with its selecting key naming ENTRY. With boot
# counting on, the builder selects through `preferred` and keeps a
# `default nixos-*` fallback, so `preferred` is the key to move when present.
with_default() { # with_default ENTRY < loader.conf
  awk -v entry="$1" '
    { line[NR] = $0; split($0, f, " "); first[NR] = f[1]; if (f[1] == "preferred") key = "preferred" }
    END {
      if (key == "") key = "default"
      for (i = 1; i <= NR; i++) {
        if (first[i] != key) print line[i]
        else if (!done) { print key " " entry; done = 1 }
      }
      if (!done) print key " " entry
    }'
}

want=$(with_default "$entry" <"$conf")
if [ "$(cat "$conf")" != "$want" ]; then
  printf '%s\n' "$want" >"$conf.tmp"
  mv "$conf.tmp" "$conf"
fi

if [ -e "$efivar" ]; then
  # An empty ID removes the variable; loader.conf is then the only default.
  bootctl set-default ""
fi

if [ -e "$efivar" ]; then
  echo "EFI LoaderEntryDefault is still set after removal; it overrides $conf" >&2
  exit 1
fi
if [ "$(cat "$conf")" != "$want" ]; then
  echo "$conf does not name $entry after the rewrite" >&2
  exit 1
fi

echo "boot default: generation $gen headless ($entry)"
