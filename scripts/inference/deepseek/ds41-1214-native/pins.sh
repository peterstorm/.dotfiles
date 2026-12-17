# shellcheck shell=bash
# DeepSeek-V4.1-Flash-1214 on ds4-native: what every step of the profile pins. Values and
# pure functions only: source it.
#
# The checkpoint is a model-level drop-in for 1017 (checked 2026-12-14 against 1017@1bae0e10):
# config.json byte-identical; the same 96,085 tensor names with the same dtypes and shapes (the
# routed Experts as released MXFP4, I8 pairs + E8M0 scales); tokenizer.json and
# tokenizer_config.json identical; the encoding's golden outputs identical, and each release's
# encoder passes the other's tests. Only the vision tower moved out of shard 1. Every one of the
# 48 shards holds new bytes (Engram's 47-48 too), so nothing is reused from 1017: the Expert
# store, the Engram layout file, the Engram copy and the Backbone are all derived again from this
# revision, by ds4-native straight from the released safetensors (no GGUF exists for 1214, and the
# engine needs none: ds4-native tools/native-gate).

# shellcheck disable=SC2034 # read by the scripts that source this
DS41_1214_REPO="deepseek-ai/DeepSeek-V4.1-Flash-1214"
# shellcheck disable=SC2034
DS41_1214_REVISION="8108c1f477ea07125394e8be834696f6f9b13cfe"

# checkpoint.manifest: "sha256 size path" for the 66 files the profile takes from the revision
# (the 48 shards, their index, config, tokenizer, chat template and the encoding reference with
# its tests); not the README, the inference/ reference code or the assets. sha256 is the LFS
# object id for the shards, a hash of the fetched file for the rest.
# shellcheck disable=SC2034
DS41_1214_MANIFEST_SHA256="0e4d3f87c29b49806f6d0a9a96572814f639063a7eda17094b2de8d3c17c95f7"
# shellcheck disable=SC2034
DS41_1214_FILES=66
# shellcheck disable=SC2034
DS41_1214_BYTES=510310666512

# Where the checkpoint lands: the second NVMe (XFS), read once by the Expert store and Engram copy
# builds and then cut down to what serving keeps (config, index, tokenizer, the DSpark head's shards
# 44-46 and the Engram shards 47-48).
# shellcheck disable=SC2034
DS41_1214_DEFAULT_HF="/models/nvme2/ds41-1214/hf"
# Room every download start leaves free beyond what is still missing, and every build step beyond
# what it writes.
# shellcheck disable=SC2034
DS41_1214_FREE_MARGIN_BYTES=$((32 * 1024 * 1024 * 1024))

# The engine: ds4-native 0162e12 (2026-12-14, peterstorm/ds4-native#3), the first commit that builds
# the Expert store, the Engram layout file and the Engram copy from a Checkpoint and serves from
# them (--checkpoint-dir, --engram-layout). Its native gate found each of them byte-identical to the
# 1017 ones built from antirez's GGUF. The 1017 profiles stay on 0023a8f: their store's header names
# a bare revision, which this engine refuses.
# shellcheck disable=SC2034
DS41_1214_DS4N_COMMIT="0162e120815567c93a55de4a9be1089126780388"

# What build-ds41-1214-native.sh derives from the Checkpoint, and where run-ds41-1214-native.sh
# serves it from:
#   NATIVE  the pool (rpool/models/ds41, the primary NVMe): the Expert store, the Backbone, the
#           Engram layout file, the engine and the serving files;
#   ENGRAM  the Engram copy, on the second NVMe beside the Checkpoint it is checked against, so its
#           scattered row reads leave the store's drive to the Experts (as 1017's copy does).
# shellcheck disable=SC2034
DS41_1214_NATIVE="/models/ds41/native-1214"
# shellcheck disable=SC2034
DS41_1214_ENGRAM="/models/nvme2/ds41-1214/engram.ds4n"
# What they take, for the space checks: 1017's store and copy, whose layouts 1214 shares (the same
# config), and the Backbone rounded up (1017's is 9,993,731,912 bytes).
# shellcheck disable=SC2034
DS41_1214_STORE_BYTES=289911341056
# The routed Experts the store holds: 384 in each of the 40 MoE layers (ds4-native core/store_layout).
# shellcheck disable=SC2034
DS41_1214_EXPERTS=15360
# shellcheck disable=SC2034
DS41_1214_ENGRAM_BYTES=202758041600
# shellcheck disable=SC2034
DS41_1214_BACKBONE_BYTES=$((10 * 1024 * 1024 * 1024))

# WARMIND-1214 (jcartu, 2026-12-14): DeepSeek's 8108c1f4 with a norm-preserving subspace abliteration
# of 132 dense tensors, attn.wo_b and ffn.shared_experts.w2 (weights and block scales) in layers 4-36;
# every other tensor bit-identical to DeepSeek's (its DERIVATIVE.json and card). The Experts, the
# Engram tables, the DSpark head and the tokenizer are DeepSeek's, so the `warmind` primary serves
# 1214's store, layout file, Engram copy and Checkpoint with this Backbone in place of DeepSeek's
# (WEIGHTS=warmind, run-ds41-1214-native.sh), as WARMIND-1017 did. main at d0b47064 (2026-12-15),
# whose last weight change is 86e6d54a (2026-12-14, "Add verified SHA256SUMS (88 files)").
# shellcheck disable=SC2034
DS41_1214_WARMIND_REPO="jcartu/WARMIND-1214"
# shellcheck disable=SC2034
DS41_1214_WARMIND_REVISION="d0b47064f3c10fd4d4a8f02badc9427bf9e3c9d0"
# The source its Backbone's header, its build mark and the launcher's check all name.
# shellcheck disable=SC2034
DS41_1214_WARMIND_SOURCE="$DS41_1214_WARMIND_REPO@$DS41_1214_WARMIND_REVISION"
# The edit, as the build's check takes it (verify-derivative-backbone.py): a full-match regex over
# Backbone tensor names and how many it must name. Its DERIVATIVE.json lists families and layers,
# not each tensor's digests, so the check compares the bytes with DeepSeek's own Backbone.
# shellcheck disable=SC2034
DS41_1214_WARMIND_EDITED_RE='layers\.([4-9]|[12][0-9]|3[0-6])\.(attn\.wo_b|ffn\.shared_experts\.w2)\.(weight|scale)'
# shellcheck disable=SC2034
DS41_1214_WARMIND_EDITED=132

# What serving reads from the Checkpoint once the store, the Backbone and the copy are built: config,
# index and tokenizer (the manifest's files that are not shards), the DSpark head's shards 44-46 and
# the Engram tables' 47-48 (read at every open to check the copy). The prune step deletes every
# other shard, 1-43 (299,290,505,560 bytes), which makes room for the copy.
# shellcheck disable=SC2034
DS41_1214_KEPT_SHARDS="44 45 46 47 48"

# ds41_1214_is_shard PATH: whether a manifest path is one of the 48 shards.
ds41_1214_is_shard() { [[ "$1" =~ ^model-000(0[1-9]|[1-3][0-9]|4[0-8])-of-00048\.safetensors$ ]]; }

# ds41_1214_is_kept_shard PATH: whether a manifest path is a shard serving keeps.
ds41_1214_is_kept_shard() {
  ds41_1214_is_shard "$1" || return 1
  local n="${1:9:2}"
  [[ " $DS41_1214_KEPT_SHARDS " == *" ${n#0} "* ]]
}

# ds41_1214_pruned_shards < MANIFEST: "<size> <path>" of each shard the prune step deletes.
ds41_1214_pruned_shards() {
  local sha size path
  while read -r sha size path; do
    if ds41_1214_is_shard "$path" && ! ds41_1214_is_kept_shard "$path"; then echo "$size $path"; fi
  done
}

# ds41_1214_step_shortfall FREE WRITES: the bytes still to free before a build step that writes
# WRITES bytes, keeping DS41_1214_FREE_MARGIN_BYTES (0 when none).
ds41_1214_step_shortfall() {
  local need=$(($2 + DS41_1214_FREE_MARGIN_BYTES))
  if (($1 >= need)); then echo 0; else echo $((need - $1)); fi
}

# The largest file huggingface_hub fetches without xet (its MAX_HTTP_DOWNLOAD_SIZE, 50 GB; the
# download keeps xet off). The Engram shards 47-48, 101.5 GB each, are over it: the hub client
# refuses them ("too large to be downloaded using the regular download method"), so
# fetch-ranges.py fetches them by HTTP range requests instead (found 2026-12-14, when the first
# download stopped there with the other 64 files complete).
# shellcheck disable=SC2034
DS41_1214_HUB_HTTP_LIMIT=50000000000

# ds41_1214_hub_files < MANIFEST: the paths the hub client fetches, one a line.
ds41_1214_hub_files() {
  awk -v limit="$DS41_1214_HUB_HTTP_LIMIT" 'NF && $2 <= limit { print $3 }'
}

# ds41_1214_ranged_files < MANIFEST: "<size> <path>" of each file fetched by range requests.
ds41_1214_ranged_files() {
  awk -v limit="$DS41_1214_HUB_HTTP_LIMIT" 'NF && $2 > limit { print $2, $3 }'
}

# ds41_1214_manifest_census < MANIFEST: "<files> <bytes>".
ds41_1214_manifest_census() {
  awk 'NF { files++; bytes += $2 } END { printf "%d %d\n", files, bytes }'
}

# ds41_1214_space_shortfall FREE PRESENT: the bytes still to free before a start (0 when none).
ds41_1214_space_shortfall() {
  local need=$((DS41_1214_BYTES - $2 + DS41_1214_FREE_MARGIN_BYTES))
  if (($1 >= need)); then echo 0; else echo $((need - $1)); fi
}

ds41_1214_gib() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1073741824 }'; }
