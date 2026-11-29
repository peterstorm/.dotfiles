#!/usr/bin/env bash
# Unit tests for scripts/inference/shared/inference-store-replicas.sh: the Store-replica parser both
# ds4-native launchers (DS4.1-1017, GLM-5.3 full) call before reserving the GPUs. Files only, in a
# scratch directory: no Docker, GPU or ssh.
# shellcheck disable=SC2016,SC2034 # each check is a single-quoted expression check() evaluates (L is read there)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/inference/shared/inference-store-replicas.sh
source "$ROOT/scripts/inference/shared/inference-store-replicas.sh"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/models/store" "$T/drive2/a" "$T/drive2/b" "$T/odd,dir"
STORE="$T/models/store/experts.ds4n"
head -c 8192 /dev/urandom >"$STORE"
cp "$STORE" "$T/drive2/a/experts.ds4n"
cp "$STORE" "$T/drive2/b/experts.ds4n"
cp "$STORE" "$T/models/store/copy.ds4n"
cp "$STORE" "$T/odd,dir/experts.ds4n"
head -c 4096 /dev/urandom >"$T/drive2/a/short.ds4n"
ln "$STORE" "$T/drive2/a/hardlink.ds4n"
ln -s "$STORE" "$T/drive2/a/symlink.ds4n"
ln -s "$T/drive2/a/experts.ds4n" "$T/drive2/b/to-a.ds4n"
ln -s "$T/odd,dir/experts.ds4n" "$T/drive2/b/to-comma.ds4n"

accepts() { inference_store_replicas "$@" 2>/dev/null; }
refuses() {
  local why=$1
  shift
  local out
  ! out=$(inference_store_replicas "$@" 2>&1) && [[ "$out" == *"$why"* ]]
}

# No replicas: the store alone, no mounts.
check "none: accepted" 'accepts "$STORE" "" "$T/models"'
check "none: --store is STORE" '[ "$INFERENCE_STORES" = "$STORE" ]'
check "none: no replicas" '[ "${#INFERENCE_STORE_REPLICAS[@]}" -eq 0 ]'
check "none: no mounts" '[ "${#INFERENCE_REPLICA_MOUNTS[@]}" -eq 0 ]'
check "spaces only: none" 'accepts "$STORE" "   " "$T/models" && [ "$INFERENCE_STORES" = "$STORE" ]'

# One copy outside the mounted root: joined into --store and mounted read-only once.
check "one: accepted" 'accepts "$STORE" "$T/drive2/a/experts.ds4n" "$T/models"'
check "one: --store" '[ "$INFERENCE_STORES" = "$STORE,$T/drive2/a/experts.ds4n" ]'
check "one: mount" '[ "${INFERENCE_REPLICA_MOUNTS[*]}" = "-v $T/drive2/a:$T/drive2/a:ro" ]'

# Two copies in two directories: both mounted, in the order named.
check "two: accepted" 'accepts "$STORE" "$T/drive2/a/experts.ds4n $T/drive2/b/experts.ds4n" "$T/models"'
check "two: --store" '[ "$INFERENCE_STORES" = "$STORE,$T/drive2/a/experts.ds4n,$T/drive2/b/experts.ds4n" ]'
check "two: mounts" '[ "${INFERENCE_REPLICA_MOUNTS[*]}" = "-v $T/drive2/a:$T/drive2/a:ro -v $T/drive2/b:$T/drive2/b:ro" ]'

# A copy under a mounted root needs no mount of its own; any of several roots counts.
check "under root: accepted" 'accepts "$STORE" "$T/models/store/copy.ds4n" "$T/elsewhere" "$T/models"'
check "under root: no mount" '[ "${#INFERENCE_REPLICA_MOUNTS[@]}" -eq 0 ]'
check "root is a prefix of a path, not of a name" 'accepts "$STORE" "$T/drive2/a/experts.ds4n" "$T/drive" && [ "${INFERENCE_REPLICA_MOUNTS[*]}" = "-v $T/drive2/a:$T/drive2/a:ro" ]'

# A symlink to a copy is resolved: the container opens the file that was checked.
check "symlink to copy: resolved" 'accepts "$STORE" "$T/drive2/b/to-a.ds4n" "$T/models" && [ "$INFERENCE_STORES" = "$STORE,$T/drive2/a/experts.ds4n" ]'

# The output of one call does not leak into the next.
accepts "$STORE" "$T/drive2/a/experts.ds4n" "$T/models"
check "reset between calls" 'accepts "$STORE" "" "$T/models" && [ "${#INFERENCE_STORE_REPLICAS[@]}" -eq 0 ] && [ "${#INFERENCE_REPLICA_MOUNTS[@]}" -eq 0 ]'

# Refusals: each names its reason.
check "relative path" 'refuses "absolute paths" "$STORE" "drive2/a/experts.ds4n" "$T/models"'
check "comma in path" 'refuses "without commas" "$STORE" "$T/odd,dir/experts.ds4n" "$T/models"'
check "resolves to a comma" 'refuses "a path with a comma" "$STORE" "$T/drive2/b/to-comma.ds4n" "$T/models"'
check "missing" 'refuses "missing Store replica" "$STORE" "$T/drive2/a/absent.ds4n" "$T/models"'
check "the store itself" 'refuses "not a copy on another drive" "$STORE" "$STORE" "$T/models"'
check "hard link to the store" 'refuses "not a copy on another drive" "$STORE" "$T/drive2/a/hardlink.ds4n" "$T/models"'
check "symlink to the store" 'refuses "not a copy on another drive" "$STORE" "$T/drive2/a/symlink.ds4n" "$T/models"'
check "the same copy twice" 'refuses "not a copy on another drive" "$STORE" "$T/drive2/a/experts.ds4n $T/drive2/b/to-a.ds4n" "$T/models"'
check "another size" 'refuses "not the size of" "$STORE" "$T/drive2/a/short.ds4n" "$T/models"'
check "missing store" 'refuses "cannot stat the store" "$T/models/store/absent.ds4n" "" "$T/models"'

# The launchers' default replicas: taken from a mounted drive, dropped with a warning from one that is
# not (/models/nvme2 mounts nofail: a missing drive costs the replicas, never the launch). The strict
# check above still applies to what is taken.
mkdir -p "$T/not-mounted"
defaults() { inference_default_replicas "$@" 2>"$T/warning"; }
check "default on a mounted drive: taken" '[ "$(defaults / /a/experts.ds4n /b/experts.ds4n)" = "/a/experts.ds4n /b/experts.ds4n" ]'
check "default on a mounted drive: no warning" '[ ! -s "$T/warning" ]'
check "default on a missing drive: none" '[ -z "$(defaults "$T/not-mounted" "$T/not-mounted/experts.ds4n")" ]'
check "default on a missing drive: says so" 'grep -Fq "$T/not-mounted is not mounted" "$T/warning" && grep -Fq "serving the store alone" "$T/warning"'
check "default on an absent mount point: none" '[ -z "$(defaults "$T/absent" "$T/absent/experts.ds4n")" ]'

# Both launchers: the default replica only from a mounted drive, and the strict check after --install,
# which builds the engine and reads no store (so a missing drive never blocks an install). The drive's
# mount is ordered before Docker, which restarts containers that bind-mount their replica from it.
for launcher in scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh \
                scripts/inference/glm53/glm53-native/run-glm53-native.sh; do
  L="$ROOT/$launcher"
  check "$launcher: the default replica is the mounted drive's" \
    'grep -Fq "STORE_REPLICAS=\"\$(inference_default_replicas /models/nvme2 /models/nvme2/" "$L" && grep -Fq "if [ -z \"\${STORE_REPLICAS+set}\" ]; then" "$L"'
  check "$launcher: the replica check follows --install" \
    '(( $(grep -n "^if \[ \"\$MODE\" = --install \]; then" "$L" | cut -d: -f1) < $(grep -n "^inference_store_replicas " "$L" | cut -d: -f1) ))'
done
check "the second drive mounts before Docker starts" \
  'grep -Fq "mountOptions = [ \"noatime\" \"nofail\" \"x-systemd.before=docker.service\" ];" "$ROOT/machines/desktop/disks.nix"'

# The engine check: a binary that opens replicas carries io::open_replicas's message.
printf 'ELF... %s ...\n' ': not a replica of it' >"$T/engine-new"
printf 'ELF... --store ...\n' >"$T/engine-old"
check "engine with replicas" 'inference_engine_reads_replicas "$T/engine-new"'
check "engine without replicas" '! inference_engine_reads_replicas "$T/engine-old"'

if ((failures > 0)); then
  echo "inference-store-replicas: $failures of $cases checks failed" >&2
  exit 1
fi
echo "inference-store-replicas: $cases checks passed"
