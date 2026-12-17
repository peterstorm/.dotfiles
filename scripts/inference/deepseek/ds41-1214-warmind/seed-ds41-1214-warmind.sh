#!/usr/bin/env bash
# Seed the WARMIND-1214 dataset from the verified 1214 TrellisMX package, so its downloader
# fetches only the 7.45 GiB that differ instead of 359.81 GiB.
#
#   seed-ds41-1214-warmind.sh [--plan]   what it would do; changes nothing
#   seed-ds41-1214-warmind.sh --apply    do it (sudo for zfs and mount)
#
# A ZFS clone of a snapshot of models/ds41/trellismx-1214, not a copy: the 119 identical files
# share their blocks, at the 16K the Engram tables were written with (a `cp` would block-clone
# too; a dd copy would cost 352 GiB). The clone takes the dataset's tuning explicitly, since a
# clone inherits from its new parent, not from its origin. Then what belongs to the 1214 package
# alone goes: its verified marker (another REPO@REV), its trust store (another publisher's key),
# its download body, and every package file outside WARMIND's manifest. hf's local-dir metadata
# stays: it is what lets hf skip the identical files.
#
# Reversible: `sudo zfs destroy rpool/models/ds41/warmind-1214` and then the @warmind-seed
# snapshot. While the clone exists, trellismx-1214 cannot be destroyed without first
# `zfs promote rpool/models/ds41/warmind-1214`. Safe while 1214 serves: a snapshot is atomic and
# the clone never writes to its origin.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/inference/deepseek/ds41-1214-warmind/pins.sh
source "$SCRIPT_DIR/pins.sh"
MANIFEST_FILE="$SCRIPT_DIR/package.manifest"

die() { echo "error: $*" >&2; exit 1; }

# The source is the 1214 TrellisMX package as its own pins name it (read in a clean shell), so a
# re-pin of 1214 moves the marker and root here too. SOURCE_ROOT overrides the root for
# tests/ds41-1214-warmind-contract.sh.
# shellcheck disable=SC2016 # the inner script expands in the clean shell, on purpose
read -r SOURCE_MARKER SOURCE_DEFAULT_ROOT < <(env -i PATH="$PATH" bash --norc --noprofile -euc \
  'source "$1"; printf "%s %s\n" "$TRELLISMX_REPO@$TRELLISMX_REVISION" "$TRELLISMX_DEFAULT_ROOT"' \
  _ "$SCRIPT_DIR/../ds41-1214-trellismx/pins.sh") && [ -n "${SOURCE_DEFAULT_ROOT:-}" ] ||
  die "cannot read the 1214 TrellisMX pins (../ds41-1214-trellismx/pins.sh)"
SOURCE_DATASET="rpool/models/ds41/trellismx-1214"
SOURCE_ROOT="${SOURCE_ROOT:-$SOURCE_DEFAULT_ROOT}"
SNAPSHOT="$SOURCE_DATASET@warmind-seed"
TARGET_DATASET="rpool/models/ds41/warmind-1214"
TARGET_ROOT="$TRELLISMX_DEFAULT_ROOT"
MODE="${1:---plan}"

case "$MODE" in
  --plan | --apply) ;;
  *) echo "usage: ${0##*/} [--plan|--apply]" >&2; exit 2 ;;
esac

[ "$(sha256sum "$MANIFEST_FILE" | cut -d' ' -f1)" = "$TRELLISMX_MANIFEST_SHA256" ] ||
  die "$MANIFEST_FILE does not match TRELLISMX_MANIFEST_SHA256 (pins.sh)"
grep -Fxq "$SOURCE_MARKER" "$SOURCE_ROOT/package/.download-complete" 2>/dev/null ||
  die "$SOURCE_ROOT/package is not the verified 1214 TrellisMX package ($SOURCE_MARKER)"
if zfs list -H -o name "$TARGET_DATASET" >/dev/null 2>&1; then
  die "$TARGET_DATASET already exists; run download-ds41-1214-warmind.sh, or destroy it to re-seed"
fi

# extraneous_files PACKAGE: its files (outside hf's .cache) that WARMIND's manifest does not name,
# one a line, or status 1 when either list cannot be made: a failed listing must never read as
# "nothing to remove".
extraneous_files() {
  local on_disk wanted
  on_disk="$(cd "$1" && find . -path ./.cache -prune -o -type f -printf '%P\n')" || { echo "error: cannot list $1" >&2; return 1; }
  wanted="$(cut -d' ' -f3 "$MANIFEST_FILE")" && [ -n "$wanted" ] || { echo "error: no paths in $MANIFEST_FILE" >&2; return 1; }
  LC_ALL=C comm -23 <(LC_ALL=C sort <<<"$on_disk") <(LC_ALL=C sort <<<"$wanted") | sed '/^$/d'
}

extras="$(extraneous_files "$SOURCE_ROOT/package")" || exit 1
echo "SEED: clone $SNAPSHOT as $TARGET_DATASET, mounted at $TARGET_ROOT"
echo "      then remove: package/.download-complete, flare-home/, .download-package.sh, and"
sed -e '/^\.download-complete$/d' -e '/^$/d' -e 's/^/        package\//' <<<"$extras"
[ "$MODE" = --apply ] || { echo "(plan only: --apply to do it)"; exit 0; }

zfs list -H -o name "$SNAPSHOT" >/dev/null 2>&1 || sudo zfs snapshot "$SNAPSHOT"
sudo zfs clone -o mountpoint=legacy -o compression=off -o recordsize=16K -o primarycache=all \
  "$SNAPSHOT" "$TARGET_DATASET"
sudo mkdir -p "$TARGET_ROOT"
# disks.nix declares the mount; until the next system rebuild, mount it here.
mountpoint -q "$TARGET_ROOT" || sudo mount -t zfs "$TARGET_DATASET" "$TARGET_ROOT"

rm -rf "${TARGET_ROOT:?}/flare-home"
rm -f "$TARGET_ROOT/.download-package.sh" "$TARGET_ROOT/package/.download-complete"
extras="$(extraneous_files "$TARGET_ROOT/package")" || exit 1
while read -r relative; do [ -z "$relative" ] || rm -f -- "$TARGET_ROOT/package/$relative"; done <<<"$extras"
left="$(extraneous_files "$TARGET_ROOT/package")" || exit 1
[ -z "$left" ] || die "files outside WARMIND's manifest remain in $TARGET_ROOT/package: $left"
echo "SEEDED: $TARGET_DATASET ($(zfs list -H -o used "$TARGET_DATASET") written). Next: download-ds41-1214-warmind.sh --wait"
