#!/usr/bin/env bash
# Store replicas for the ds4-native launchers (DS4.1-1017 and GLM-5.3 full): copies of an Expert store
# on other NVMe drives, read beside the store so the drives' bandwidth adds up (ds4-native serving.md,
# Store replicas). The engine checks each copy's header, size and 64 sampled pages when it opens them;
# this checks what a launcher can see before the GPUs are reserved, and derives what the launch needs.
#
#   inference_store_replicas STORE "NAMED" MOUNTED_ROOT...
#     STORE         the Expert store (the file the engine's other reads already go to)
#     NAMED         space-separated absolute paths of its copies (empty: none)
#     MOUNTED_ROOT  directories the container already mounts: a replica under one gets no mount of its own
#   On success it sets
#     INFERENCE_STORE_REPLICAS  each replica's resolved path (the file the container opens is the one checked)
#     INFERENCE_STORES          the engine's --store: STORE,replica,... (STORE alone without replicas)
#     INFERENCE_REPLICA_MOUNTS  docker -v arguments, read-only, once for each replica directory no root holds
#   On a replica that is not a copy on another file it prints the reason and returns 1.
#
#   inference_default_replicas DRIVE DEFAULT...
#     A launcher's default replicas (the ones it names when STORE_REPLICAS is unset), space-separated on
#     stdout when DRIVE is a mounted filesystem; when it is not, nothing, and a warning on stderr. The
#     drive is mounted nofail (machines/desktop/disks.nix): a missing one costs the replicas, never the
#     launch. Replicas the operator names are not defaults and stay strict (inference_store_replicas).
#
#   inference_engine_reads_replicas ENGINE
#     Returns 0 when the engine binary opens Store replicas (io::open_replicas, ds4-native 4ccad6e for GLM-5.3
#     and 9d75fc6 for DS4.1): an engine from before them would take STORE,replica for one file name.

inference_store_replicas() {
  local store=$1 named_list=$2
  shift 2
  local -a roots=("$@") named=()
  INFERENCE_STORE_REPLICAS=() INFERENCE_REPLICA_MOUNTS=() INFERENCE_STORES=$store
  read -r -a named <<<"$named_list"
  # A replica is another file than STORE and than every other replica: by device and inode, so a
  # symlink or hard link to one of them is the file it names (it would add no drive).
  local -A file_of=() dir_mounted=()
  local id
  id=$(stat -L -c %d:%i "$store") || { echo "error: cannot stat the store $store" >&2; return 1; }
  file_of[$id]=$store
  local n r dir root under
  for n in "${named[@]}"; do
    [[ "$n" == /* && "$n" != *,* ]] || { echo "error: STORE_REPLICAS takes absolute paths without commas: $n" >&2; return 1; }
    [ -f "$n" ] || { echo "error: missing Store replica $n (STORE_REPLICAS= serves the store alone)" >&2; return 1; }
    r=$(realpath -e "$n")
    [[ "$r" != *,* ]] || { echo "error: STORE_REPLICAS: $n resolves to $r, a path with a comma" >&2; return 1; }
    id=$(stat -L -c %d:%i "$r")
    [ -z "${file_of[$id]:-}" ] || { echo "error: STORE_REPLICAS: $n is the file ${file_of[$id]} is, not a copy on another drive" >&2; return 1; }
    file_of[$id]=$n
    [ "$(stat -c %s "$r")" = "$(stat -L -c %s "$store")" ] || { echo "error: $n is not the size of $store: not a copy of it" >&2; return 1; }
    INFERENCE_STORE_REPLICAS+=("$r")
    dir=$(dirname "$r") under=
    for root in "${roots[@]}"; do [[ "$r" == "$root"/* ]] && under=1; done
    if [ -z "$under" ] && [ -z "${dir_mounted[$dir]:-}" ]; then
      dir_mounted[$dir]=1
      INFERENCE_REPLICA_MOUNTS+=(-v "$dir:$dir:ro")
    fi
  done
  # shellcheck disable=SC2034 # an output: the caller reads it
  INFERENCE_STORES=$(IFS=,; echo "$store${INFERENCE_STORE_REPLICAS[*]:+,${INFERENCE_STORE_REPLICAS[*]}}")
}

inference_default_replicas() {
  local drive=$1
  shift
  if ! mountpoint -q "$drive" 2>/dev/null; then
    echo "warning: $drive is not mounted; serving the store alone (default replicas: $*)" >&2
    return 0
  fi
  echo "$*"
}

inference_engine_reads_replicas() {
  grep -aqF -- 'not a replica of it' "$1"
}
