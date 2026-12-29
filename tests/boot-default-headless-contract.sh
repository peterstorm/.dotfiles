#!/usr/bin/env bash
# Contract for the desktop's boot default: the newest generation's headless
# entry, enforced by the bootloader installer on every apply path.
#
# The desktop has no unattended reboot test, and a wrong default is only
# visible after the next boot (2026-12-08: generation 91 booted over 92 and
# hung on the removed ZFS datasets). So the selector and the loader.conf
# rewrite are pinned here against fixture ESPs, including the graphical
# specialisation, which shares the version string and must never be picked,
# and the EFI variable that used to outrank loader.conf.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELECTOR="$ROOT/scripts/boot-pin-entry.sh"
DEFAULT="$ROOT/scripts/boot-default-headless.sh"
APPLY="$ROOT/system-apply.sh"
DOC="$ROOT/scripts/inference/runbooks/gaming-desktop.md"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# As nixpkgs' systemd-boot-builder.py writes them (27.05): the generation is in
# the title, after the specialisation when there is one.
entry() { # entry <dir> <filename> <title> <generation>
  mkdir -p "$1"
  cat >"$1/$2" <<EOF
title $3 (Generation $4 NixOS Axolotl 27.05.20261216.23bf328 (Linux 6.18.68), built on 2026-12-29)
version $4
linux /EFI/nixos/linux.efi
options init=/nix/store/x-nixos-system-desktop/init root=fstab
EOF
}

# ── selector ────────────────────────────────────────────────────────────────
sel="$tmp/sel"
entry "$sel" nixos-aaa.conf 'NixOS' 78
entry "$sel" nixos-bbb.conf 'NixOS' 79
entry "$sel" nixos-ccc.conf 'NixOS (graphical)' 79
entry "$sel" nixos-ddd.conf 'NixOS' 80
# Decoys: a prefix collision on the generation number, and the same generation
# under a title that is not the headless entry.
entry "$sel" nixos-eee.conf 'NixOS' 790
entry "$sel" nixos-fff.conf 'NixOS 79 (recovery)' 79

selected=$("$SELECTOR" 79 "$sel")
[ "$selected" = "nixos-bbb.conf" ] ||
  fail "generation 79 selected '$selected' (want the headless nixos-bbb.conf)"

selected=$("$SELECTOR" 78 "$sel")
[ "$selected" = "nixos-aaa.conf" ] || fail "generation 78 selected '$selected'"

if "$SELECTOR" 81 "$sel" >/dev/null; then
  fail "a generation with no headless entry must fail, not fall back"
fi
if "$SELECTOR" 79 "$sel/missing" >/dev/null 2>&1; then
  fail "a missing entry directory must fail"
fi
if "$SELECTOR" '79.conf' "$sel" >/dev/null 2>&1; then
  fail "a non-numeric generation must be rejected"
fi

# Under pipefail (the Nix-packaged copy) a long entry must still select.
big="$tmp/big"
entry "$big" nixos-big.conf 'NixOS' 92
seq 1 200000 | sed 's/^/title padding /' >>"$big/nixos-big.conf"
selected=$(bash -o pipefail "$SELECTOR" 92 "$big")
[ "$selected" = "nixos-big.conf" ] || fail "a long entry under pipefail selected '$selected'"

# The builder this flake pins still writes entries the way `entry` does.
builder=$(nix eval --raw --impure --expr \
  "(builtins.getFlake \"git+file://$ROOT\").inputs.nixpkgs.outPath")/nixos/modules/system/boot/loader/systemd-boot/systemd-boot-builder.py
for line in \
  'title = "{name}{profile}{specialisation} (Generation {generation} {label}, built on {build_date})".format(' \
  'specialisation=" (%s)" % specialisation if specialisation else "",' \
  'f"version {generation}",'; do
  grep -Fq -- "$line" "$builder" ||
    fail "nixpkgs writes boot entries differently now; boot-pin-entry.sh must follow: no '$line' in $builder"
done

# ── boot default ────────────────────────────────────────────────────────────
# A plain fake for bootctl: `set-default ""` removes the variable, as the real
# one does; any other call is recorded and fails the contract below.
bin="$tmp/bin"
mkdir -p "$bin"
cat >"$bin/bootctl" <<'EOF'
#!/bin/sh
echo "$*" >>"$BOOTCTL_LOG"
if [ "$1" = set-default ] && [ "$2" = "" ]; then rm -f "$BOOT_DEFAULT_EFIVAR"; exit 0; fi
exit 1
EOF
chmod +x "$bin/bootctl"

esp() { # esp <dir> <loader.conf body>: an ESP with generations 91 and 92
  entry "$1/loader/entries" nixos-g91.conf 'NixOS' 91
  entry "$1/loader/entries" nixos-g91x.conf 'NixOS (graphical)' 91
  entry "$1/loader/entries" nixos-g92.conf 'NixOS' 92
  entry "$1/loader/entries" nixos-g92x.conf 'NixOS (graphical)' 92
  printf '%s\n' "$2" >"$1/loader/loader.conf"
}

run_default() { # run_default <esp> <generation> [efivar]
  PATH="$ROOT/scripts:$bin:$PATH" \
    BOOT_DEFAULT_EFIVAR="${3:-$tmp/no-efivar}" BOOTCTL_LOG="$tmp/bootctl.log" \
    "$DEFAULT" "$1" "$2"
}

# The graphical apply left the graphical entry as default, and an EFI pin
# names the previous generation: both are undone.
a="$tmp/a"
esp "$a" $'timeout 5\ndefault nixos-g92x.conf\nconsole-mode keep'
efivar="$tmp/LoaderEntryDefault"
printf 'nixos-g91.conf' >"$efivar"
: >"$tmp/bootctl.log"
run_default "$a" 92 "$efivar" >/dev/null
[ "$(cat "$a/loader/loader.conf")" = $'timeout 5\ndefault nixos-g92.conf\nconsole-mode keep' ] ||
  fail "loader.conf not rewritten to the headless entry in place: $(cat "$a/loader/loader.conf")"
[ ! -e "$efivar" ] || fail "the EFI pin survived"
[ "$(cat "$tmp/bootctl.log")" = "set-default " ] ||
  fail "unexpected bootctl calls: $(cat "$tmp/bootctl.log")"

# Idempotent: an already-correct ESP is not rewritten and bootctl is not called.
: >"$tmp/bootctl.log"
touch -d '2001-01-01' "$a/loader/loader.conf"
run_default "$a" 92 >/dev/null
[ "$(stat -c %Y "$a/loader/loader.conf")" = "$(date -d 2001-01-01 +%s)" ] ||
  fail "an already-correct loader.conf was rewritten"
[ ! -s "$tmp/bootctl.log" ] || fail "bootctl called with no EFI pin set"

# Boot counting selects through `preferred`; that key moves, the fallback stays.
b="$tmp/b"
esp "$b" $'timeout 5\npreferred nixos-g92x.conf\ndefault nixos-*\nconsole-mode keep'
run_default "$b" 92 >/dev/null
[ "$(cat "$b/loader/loader.conf")" = $'timeout 5\npreferred nixos-g92.conf\ndefault nixos-*\nconsole-mode keep' ] ||
  fail "boot counting: preferred not moved: $(cat "$b/loader/loader.conf")"

# A loader.conf with no default gains one.
c="$tmp/c"
esp "$c" $'timeout 5'
run_default "$c" 91 >/dev/null
[ "$(cat "$c/loader/loader.conf")" = $'timeout 5\ndefault nixos-g91.conf' ] ||
  fail "missing default not added: $(cat "$c/loader/loader.conf")"

# A generation with no headless entry fails and leaves loader.conf alone.
d="$tmp/d"
esp "$d" $'timeout 5\ndefault nixos-g92.conf'
if run_default "$d" 93 >/dev/null 2>&1; then
  fail "a generation with no headless entry must fail the install"
fi
[ "$(cat "$d/loader/loader.conf")" = $'timeout 5\ndefault nixos-g92.conf' ] ||
  fail "a failed selection changed loader.conf"

# An EFI pin that cannot be removed fails rather than warns.
e="$tmp/e"
esp "$e" $'timeout 5\ndefault nixos-g92.conf'
mkdir -p "$tmp/stuck"
cat >"$tmp/stuck/bootctl" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$tmp/stuck/bootctl"
printf 'nixos-g91.conf' >"$tmp/stuck-efivar"
if PATH="$ROOT/scripts:$tmp/stuck:$PATH" BOOT_DEFAULT_EFIVAR="$tmp/stuck-efivar" \
  "$DEFAULT" "$e" 92 >/dev/null 2>&1; then
  fail "an EFI pin that survives removal must fail"
fi

if "$DEFAULT" >/dev/null 2>&1; then fail "a missing ESP argument must be rejected"; fi

# ── wiring ──────────────────────────────────────────────────────────────────
wiring="$({
  cd "$ROOT"
  nix eval --json \
    --apply 'desktop: let c = desktop.config; g = c.specialisation.graphical.configuration; in {
      install = c.boot.loader.systemd-boot.extraInstallCommands;
      graphicalInstall = g.boot.loader.systemd-boot.extraInstallCommands;
      unit = c.systemd.services.boot-default-headless.serviceConfig.ExecStart;
      wanted = c.systemd.services.boot-default-headless.wantedBy;
    }' \
    .#nixosConfigurations.desktop
})"
jq -e '
  (.install | test("/bin/boot-default-headless /boot")) and
  .graphicalInstall == .install and
  (.unit | test("/bin/boot-default-headless /boot$")) and
  (.wanted | index("multi-user.target"))
' <<<"$wiring" >/dev/null || fail "desktop does not wire the boot default into install and boot: $wiring"

if grep -Eq 'set-default|LoaderEntryDefault' "$APPLY"; then
  fail "system-apply.sh manages the EFI pin again; the installer owns the boot default"
fi
tr -s ' \n' '  ' <"$DOC" | grep -Fq -- 'machines/desktop/boot-default.nix' ||
  fail "scripts/inference/runbooks/gaming-desktop.md does not point at machines/desktop/boot-default.nix"

printf 'PASS: the boot default is always the newest generation headless entry, on every apply path\n'
