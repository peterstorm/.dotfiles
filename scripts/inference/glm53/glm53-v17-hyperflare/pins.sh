# shellcheck shell=bash
# shellcheck disable=SC2034 # every value here is read by the scripts that source it
# The one place the GLM-5.3 v17 Hyperflare profile's sources and names are
# pinned. The build script passes the commits to the Dockerfile as required
# build arguments, the image records them as labels, and the export and run
# scripts refuse an image whose labels differ (v17_image_matches_pins). Source
# it; it defines values and pure functions only (and sources hyperflare-variants.sh,
# which does the same).
# tests/glm53-flash-hyperflare-tp2-v17-contract.sh pins the values and
# tests/glm53-v17-hyperflare-unit.sh the functions.
#
# v17 is upstream Hyperflare instead of the AzallazA fork v16 runs, with the Local
# Inference Lab work that adds sequence-parallel row-sharded prefill for GLM-5.3
# Flash (recipes #55, FlashInfer #151). Third pin (2026-11-28 evening): both PRs
# merged that afternoon with the trees the second pin had, so v17 now pins the
# three mains, which add fixes a v17 core bakes in:
#   - FlashInfer #154: GPU-scope epoch read-before-advance ordering in the PCIe
#     graph collectives (a deadlock in the oneshot/twoshot AllReduce GLM's TP2
#     decode runs on), and #155 (DS4.1's MXFP4 indexer; inert for GLM)
#   - Hyperflare #550: a repeated long prompt resumes from its prefix checkpoint on
#     cores without terminal-prefill graphs instead of a full prefill; #568 (prefix
#     eviction keeps recent large prefixes); #212 (checkpoint context ceilings);
#     70e0f4a8 (TP startup drain hang, VLM teardown deadlock); #573 (tool calls
#     whose closing tag is cut at EOS)
# Every pin also carries FlashInfer #113 (the GLM DCP decode-pool negative-slot fix
# v16's b12x base lacks). Pinning commits, not branches, means upstream moving on
# cannot change what this profile builds. History: the first pin (PR heads
# 3009ec52 / 82f23e5e on old bases) had a ZeRO-3 KDA template bug; the second
# (PR heads 71c9830c / 6d2f90c8 on main, with Hyperflare c9935887) is what the
# merges took unchanged; the third (2026-11-28: Hyperflare 19c098c8, recipes
# 72494813, FlashInfer 335459b2) is the three mains above.
#
# Fourth pin (2026-11-30): Hyperflare's v0.5.0 release and the recipes/FlashInfer
# pair recipes main locks at that hour. Every core must be re-exported (the receipt
# check below refuses the third pin's). What it adds for GLM:
#   - export: a39f6777 (silent core corruption: the AOT lowering let Inductor move a
#     mutation ahead of a read through multi-output ops such as split/chunk/topk, and
#     cached weight payloads copied dirty post-warmup bytes where an allocation asked
#     for zeros, so initial-state.safetensors could differ export to export); #581
#     (USE_NODE_PRIORITY on exported graphs, for FlashInfer #151's high-priority
#     PCIe DMA streams)
#   - serving: 99339606 (tool arguments under a schema with no type were
#     re-stringified, GLM's ArgumentTags parser included); 1a5d4d8c (finish_early
#     and preemption could evict every unpinned prefix checkpoint on the GPU; a TP
#     peer-exit race); #613 (deferred-prefill checkpoints, shared-page accounting);
#     #582 (no prefill split at zero-budget checkpoint anchors); #619 (MTP keeps
#     speculating with host-side stop strings); #540 (speculation keeps its tuning
#     across idle); #626 (speculative reasoning under grammar constraints)
#   - FlashInfer #183: fixes across the PCIe collectives (the oneshot/twoshot
#     AllReduce GLM's TP2 decode runs on), the NVFP4/MXFP8 TC-GEMV and dense MLA;
#     #180 (DSA indexer deferred-reduce race); #170 (PCIe DMA all_gather forwards
#     from ring scratch); #165 (decode PDL, opt-in and not enabled here)
# #620 / recipes #94 remove copy and history drafts in step; v17 exports
# --mtp-only, so neither changes what a v17 core speculates with.

# NVIDIA/hyperflare-inference: ignition (preparation), heliopause and the native
# flare server, all three from this one commit: the v0.5.0 release (2026-11-30
# 02:39Z; the tag object is 45fca7cf, this is the commit it names). Newer than the
# commit recipes main locks (below); the Dockerfile re-locks onto this one.
V17_HYPERFLARE_INFERENCE_COMMIT="0a8c20f4443229d2292853f9477886911e5f00c6"
# What recipes main's own lock pins (Hyperflare main 2026-11-28 14:57Z, #212, before
# #550; unchanged through recipes 18c9055e), kept so the contract can show the override.
V17_RECIPES_LOCKED_HYPERFLARE_INFERENCE_COMMIT="d3d0e783555c023ba742d53ce7c77833df55d0d0"
# local-inference-lab/hyperflare-recipes main 2026-11-30 02:16Z: the third pin plus
# DS4.1 and Qwen3.8 work that leaves recipes/glm53 untouched, shared component
# changes (projection overlap, speculation, vocabulary sampling), #94 (copy/history
# drafts removed), and the lock moved to FlashInfer 86c9f67a.
V17_RECIPES_COMMIT="18c9055ed5d9871373c366d8c2b8e9f3070d5f3c"
# local-inference-lab/flashinfer main 2026-11-30 02:08Z: the third pin plus the
# fixes above and the 19-PR gb202-preview DS4.1 tuning stack; the commit recipes
# 18c9055e locks.
V17_FLASHINFER_COMMIT="86c9f67a2d75cf0f7af9707526bc8311829dcc01"

# Local patches the image applies over the recipes commit, in name order, from
# patches/recipes/ beside this file (the build context). The pin is the sha256 of
# their concatenated bytes (v17_patches_digest): the build script, the Dockerfile and
# the image label all check it, and the unit test recomputes it, so a patch cannot
# change without this line, the tag and the label changing with it.
#   0001-glm53-host-embedding.patch  --host-embedding: the 1.18 GiB/GPU token
#     embedding in core-mapped host memory (the patch header has the why and the
#     measurement); exported by default (EMBEDDING=host)
#   0002-glm53-row-shard-headroom.patch  --row-shard-headroom: the planner's chunk
#     headroom priced at prefill_chunk / TP rows under row-sharded attention, the
#     opt-in that lets PREFILL=rowshard export at TP2 (measured, not derived: the
#     header says why)
V17_RECIPES_PATCHES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/patches/recipes"
V17_RECIPES_PATCHES_DIGEST="df21945377cd427e8723f1a87d445c4d83cbe1c8747362c5b66d7adf9227c48e"

# The image tag names all three sources (short ids), the patch set and the CUDA toolkit.
V17_IMAGE="peterstorm/glm53-hyperflare-upstream:hfi${V17_HYPERFLARE_INFERENCE_COMMIT:0:8}-hfr${V17_RECIPES_COMMIT:0:8}-fi${V17_FLASHINFER_COMMIT:0:8}-rp${V17_RECIPES_PATCHES_DIGEST:0:8}-cu131"

# The checkpoints. v17 exports the Hyperflare GLM-5.3 variants v16's profiles
# serve. hyperflare-variants.sh owns what a variant is: its checkpoint directory
# (which ignition uses as the model name), the build receipt a built one carries,
# its provenance. v16 is nvidia/GLM-5.3-Flash-FP4-Local as downloaded; uncensored
# is dealignai's build converted into v16's storage. Each variant gets its own v17
# container and served id (v17_variant_container, v17_variant_served); the state
# root, and so the core store, is shared, and receipts are per variant and mode.
# shellcheck source=scripts/inference/glm53/hyperflare-variants.sh
source "$(dirname "${BASH_SOURCE[0]}")/../hyperflare-variants.sh"
V17_VARIANTS=(v16 uncensored)
V17_CHECKPOINT="nvidia/GLM-5.3-Flash-FP4-Local@76348ddb2be2e35e39ecfc00e75dc07703f4f3d5"
# The default state root (flare-home/, core receipts, logs). Export and run take it
# from here, so they cannot disagree about where cores live; V17_ROOT overrides it.
# On the second NVMe, where every v17 core was exported (rpool has no room for them).
V17_DEFAULT_ROOT="/models/nvme2/glm53-hyperflare-v17"

# The local development signing key v16's export minted (sha256 of its ed25519
# public key). The v17 export seeds its own state root with a copy of that key,
# so v17 cores are signed by the key the operator accepted on 2026-11-14.
V17_SIGNING_KEY_FINGERPRINT="f2bca6f9fd072391b10fc6fbd7c2cafd2e0e518fde57e0b05f2d48a22ef1e052"

# Image label keys, in the order v17_image_labels_format prints them.
V17_LABEL_HFI="ai.peterstorm.inference.hyperflare-commit"
V17_LABEL_HFR="ai.peterstorm.inference.recipes-commit"
V17_LABEL_FI="ai.peterstorm.inference.flashinfer-commit"
V17_LABEL_RP="ai.peterstorm.inference.recipes-patches"

# v17_image_labels_format: the docker inspect --format string that prints the
# three source labels and the patch-set label on one line, space-separated.
v17_image_labels_format() {
  printf '{{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}}' \
    "$V17_LABEL_HFI" "$V17_LABEL_HFR" "$V17_LABEL_FI" "$V17_LABEL_RP"
}

# v17_image_matches_pins "HFI HFR FI RP": status 0 when an image's four labels are
# exactly the pins; otherwise status 1 and the first mismatch on stdout. An image
# built before the patch set has no fourth label and is refused by name. Pure.
v17_image_matches_pins() {
  local hfi hfr flashinfer patches extra
  read -r hfi hfr flashinfer patches extra <<<"$1"
  if [ -n "$extra" ]; then echo "unexpected label text '$extra'"; return 1; fi
  if [ "$hfi" != "$V17_HYPERFLARE_INFERENCE_COMMIT" ]; then
    echo "hyperflare-inference ${hfi:-<none>}, expected $V17_HYPERFLARE_INFERENCE_COMMIT"; return 1
  fi
  if [ "$hfr" != "$V17_RECIPES_COMMIT" ]; then
    echo "hyperflare-recipes ${hfr:-<none>}, expected $V17_RECIPES_COMMIT"; return 1
  fi
  if [ "$flashinfer" != "$V17_FLASHINFER_COMMIT" ]; then
    echo "flashinfer ${flashinfer:-<none>}, expected $V17_FLASHINFER_COMMIT"; return 1
  fi
  if [ "$patches" != "$V17_RECIPES_PATCHES_DIGEST" ]; then
    echo "recipes patches ${patches:-<none>}, expected $V17_RECIPES_PATCHES_DIGEST"; return 1
  fi
}

# v17_patches_digest DIR: the sha256 of DIR's *.patch files concatenated in byte
# order of their names (the order the Dockerfile applies them); status 1 when DIR
# has none. Reads the files, nothing else.
v17_patches_digest() {
  local LC_ALL=C
  local files=("$1"/*.patch)
  [ -f "${files[0]}" ] || return 1
  cat -- "${files[@]}" | sha256sum | cut -d' ' -f1
}

# Where a v17 export keeps the token embedding (patches/recipes/0001):
#   host    (default) core-mapped host memory, --host-embedding: 1.18 GiB more
#           KV room per GPU at TP2
#   device  upstream's placement, replicated in each GPU's memory
V17_EMBEDDINGS=(host device)

# v17_embedding_flags PLACEMENT: the export flags the placement adds, one per line;
# status 1 for an unknown placement. Pure.
v17_embedding_flags() {
  case "$1" in
    host) echo --host-embedding ;;
    device) ;;
    *) return 1 ;;
  esac
}

# v17_resolve_embedding PLACEMENT: PLACEMENT itself when known, else status 2 with
# the known placements on stderr (the form every launcher's top level wants).
v17_resolve_embedding() {
  v17_embedding_flags "$1" >/dev/null 2>&1 || {
    echo "error: unknown EMBEDDING '$1' (known: ${V17_EMBEDDINGS[*]})" >&2
    return 2
  }
  echo "$1"
}

# The three prefill modes a v17 core is exported in. Each is its own core and
# receipt, so the A/B is the same image, checkpoint and capacities with only the
# prefill path changed:
#   rowshard   PR #55: --row-shard-prefill --row-shard-attention with 12288-token
#              chunks. Over PCIe (this box) row-sharded attention engages only for
#              prefill graphs of 12288+ tokens (glm53/stack.py
#              ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE; 4096 and 8192 are RoCE's), and
#              12288 is the size the PR was validated at; smaller chunks would
#              silently keep head-sharded attention. It also loads replicated
#              attention weights and a chunk-sized RowShardExchangeScratch on every
#              rank, which upstream sized at TP4 (the only GLM shape it qualifies).
#              At TP2 kernel tuning runs out of device memory even with VISION=0,
#              CONC=2 and the host embedding, because the planner's 2 GiB chunk
#              headroom leaves it no scratch; the mode therefore adds
#              --row-shard-headroom (patches/recipes/0002) and exports text-only at
#              four slots (2026-11-29; the runbook has the numbers)
#   pipelined  --row-shard-prefill alone, 8192-token chunks: each prefill graph
#              splits into two halves whose reduce-scatter/all-gather overlap the
#              other half's compute (stack.py _prefill_pipelined; the PCIe MoE
#              reserves 8 SMs for it). No attention replicas and no exchange
#              scratch, so it fits where rowshard does not; 8192 keeps the chunk
#              below the row-sharded attention threshold and splits into TP2 halves
#              of whole 128-row tiles
#   baseline   upstream's default: head-sharded prefill, 4096-token chunks (what
#              would be served otherwise; the chunk size is part of the comparison)
V17_PREFILL_MODES=(rowshard pipelined baseline)

# The smallest prefill graph that runs row-sharded attention over PCIe (PR #55),
# and the smallest that pipelines (glm53/stack.py PIPELINED_PREFILL_TOKENS).
V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE=12288
V17_PIPELINED_PREFILL_MIN_TOKENS=2048

# v17_prefill_chunk MODE: the prefill chunk size the mode exports with; status 1
# for an unknown mode. Pure.
v17_prefill_chunk() {
  case "$1" in
    rowshard) echo "$V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE" ;;
    pipelined) echo 8192 ;;
    baseline) echo 4096 ;;
    *) return 1 ;;
  esac
}

# v17_prefill_flags MODE: the ignition export flags the mode adds, one per line
# (none for baseline); status 1 for an unknown mode. Pure.
v17_prefill_flags() {
  case "$1" in
    rowshard) printf '%s\n' --row-shard-prefill --row-shard-attention --row-shard-headroom ;;
    pipelined) printf '%s\n' --row-shard-prefill ;;
    baseline) ;;
    *) return 1 ;;
  esac
}

# v17_prefill_capacity MODE: "VISION CONC", the image input (1 or 0) and slot count
# the mode exports at unless VISION/CONC say otherwise; status 1 for an unknown mode.
# rowshard fits TP2 on 96 GB GPUs only text-only at four slots: at CONC=5, 6 and 8
# sequence.kda_prefill.segment has no configuration within the 304 MiB tuning
# scratch the headroom patch leaves (measured 2026-11-29). Pure.
v17_prefill_capacity() {
  case "$1" in
    rowshard) echo "0 4" ;;
    pipelined | baseline) echo "1 8" ;;
    *) return 1 ;;
  esac
}

# v17_resolve_prefill MODE: MODE itself for a known mode, else status 2 with the
# known modes on stderr (the form every launcher's top level wants).
v17_resolve_prefill() {
  v17_prefill_chunk "$1" >/dev/null 2>&1 || {
    echo "error: unknown PREFILL '$1' (known: ${V17_PREFILL_MODES[*]})" >&2
    return 2
  }
  echo "$1"
}

# v17_resolve_variant VARIANT: VARIANT itself when v17 serves it, else status 2
# with the variants it serves on stderr (the form every launcher's top level wants).
v17_resolve_variant() {
  local known
  for known in "${V17_VARIANTS[@]}"; do
    if [ "$1" = "$known" ]; then echo "$1"; return 0; fi
  done
  echo "error: unknown VARIANT '$1' (known: ${V17_VARIANTS[*]})" >&2
  return 2
}

# v17_variant_container VARIANT / v17_variant_served VARIANT: the container and
# served id. v16 keeps the profile's plain names; another variant appends its
# own, as v16's profiles name glm53-flash-hyperflare-tp2-uncensored. Status 1 for
# a variant v17 does not serve. Pure.
v17_variant_container() {
  v17_resolve_variant "$1" >/dev/null 2>&1 || return 1
  if [ "$1" = v16 ]; then echo glm53-flash-hyperflare-tp2-v17; else echo "glm53-flash-hyperflare-tp2-v17-$1"; fi
}
v17_variant_served() {
  v17_resolve_variant "$1" >/dev/null 2>&1 || return 1
  if [ "$1" = v16 ]; then echo glm-5.3-flash-hyperflare-tp2-v17; else echo "glm-5.3-flash-hyperflare-tp2-v17-$1"; fi
}

# v17_profile VARIANT PREFILL: "<variant>-<prefill>", the name a core receipt, a
# boot receipt and an export log carry; status 1 unless both exist. Pure.
v17_profile() {
  { v17_resolve_variant "$1" && v17_prefill_chunk "$2"; } >/dev/null 2>&1 || return 1
  echo "$1-$2"
}

# v17_entry_from_export_log MODEL < LOG: the cache entry an ignition export
# published, from its last "Exported cache entry: <path>/MODEL/VERSION" line
# (ignition/cli/serve.py prints it); status 1 when the log has none for MODEL.
# VERSION is whatever the exporter chose: one path segment of [A-Za-z0-9._-]. Pure.
v17_entry_from_export_log() {
  local entry
  entry="$(sed -nE "s|^Exported cache entry: (/.*/$1/[A-Za-z0-9._-]+)/?\$|\\1|p" | tail -1)"
  [ -n "$entry" ] || return 1
  echo "$entry"
}

# v17_core_of_entry ENTRY: the "MODEL@VERSION" name flare run accepts for a
# cache entry path .../MODEL/VERSION. Pure.
v17_core_of_entry() {
  local version="${1##*/}" parent="${1%/*}"
  echo "${parent##*/}@$version"
}

# v17_receipt_core MODEL PREFILL < RECEIPT: the core a v17 export receipt names,
# parsed and checked once: status 1 with the reason on stdout unless the receipt
# names exactly one MODEL@VERSION core exported in PREFILL mode from the three pinned
# sources. A core carries kernels and graphs compiled from those sources, so one from
# an earlier pin is refused rather than served under today's labels. The recipes
# patch set is not part of it: the patches shape the export plan (host embedding,
# row-shard headroom), and the core's plan is the core's own. Pure.
v17_receipt_core() {
  local receipt core prefill source pinned exported
  receipt="$(cat)"
  core="$(sed -n 's/^core=//p' <<<"$receipt")"
  prefill="$(sed -n 's/^prefill=//p' <<<"$receipt")"
  if [ "$(grep -c '^core=' <<<"$receipt")" != 1 ]; then echo "the receipt must name exactly one core"; return 1; fi
  if ! [[ "$core" =~ ^"$1"@[A-Za-z0-9._-]+$ ]]; then echo "the receipt names core '$core', expected $1@<version>"; return 1; fi
  if [ "$prefill" != "$2" ]; then echo "the receipt is for prefill '${prefill:-<none>}', expected $2"; return 1; fi
  for source in hyperflare_inference:"$V17_HYPERFLARE_INFERENCE_COMMIT" recipes:"$V17_RECIPES_COMMIT" \
                flashinfer:"$V17_FLASHINFER_COMMIT"; do
    pinned="${source#*:}" source="${source%%:*}"
    exported="$(sed -n "s/^$source=//p" <<<"$receipt")"
    if [ "$exported" != "$pinned" ]; then
      echo "the core was exported from $source ${exported:-<none>}, expected $pinned; re-export it"; return 1
    fi
  done
  echo "$core"
}
