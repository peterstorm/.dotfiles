# shellcheck shell=bash
# shellcheck disable=SC2034 # every value here is read by the scripts that source it
# The one place the GLM-5.3 v18 Hyperflare profile's sources and names are
# pinned. The build script passes the commits to the Dockerfile as required
# build arguments, the image records them as labels, and the export and run
# scripts refuse an image whose labels differ (v18_image_matches_pins). Source
# it; it defines values and pure functions only (and sources hyperflare-variants.sh,
# which does the same).
# tests/glm53-flash-hyperflare-tp2-v18-contract.sh pins the values and
# tests/glm53-v18-hyperflare-unit.sh the functions.
#
# v18 is v18's profile re-pinned (2026-12-08) to Hyperflare's v0.7.2 release and
# the recipes/FlashInfer mains of that hour. Same shape as v18: upstream
# Hyperflare instead of the AzallazA fork v16 runs, the Local Inference Lab
# sequence-parallel row-sharded prefill (recipes #55, FlashInfer #151), and the
# two local patches (host embedding, row-shard headroom). Every core must be
# re-exported (the receipt check below refuses a v18 pin's). What the move adds
# for GLM:
#   - recipes #174: opt-in NVFP4 MTP draft head and draft-projection
#     quantization (--draft-head-quantization nvfp4
#     --draft-projection-quantization nvfp4, on every v18 core): each draft step
#     reads a 1.83x smaller head, 3.56x smaller eh_proj and 1.83x smaller
#     layer-45 o_proj; v18's receipts project +10-20% decode
#   - recipes #107: two-term A4 activation quantization for routed prefill
#     (a4_prefill_terms=2 whenever A4 prefill is active): full-vocab KLD
#     0.05738 -> 0.04372 and top-1 match 91.01% -> 92.23% on the FP4-Local
#     checkpoint, at +8.4 MiB MoE prefill scratch per rank
#   - recipes #172: the collectives' zero_addend priming buffer is shared and
#     forward scratch stays empty: duplicate read-only zero tensors and
#     redundant zero-fill kernels (the 553 MiB MLA context slab, zeroed 11x per
#     chunk) are gone
#   - recipes #173: KDA prefill output norm fused into the MXFP8 o_proj and
#     redundant staging copies dropped (bitwise-exact, rtol=0)
#   - Hyperflare #816: cuInit VA bookends around runtime-core fixed windows
#     (verified on SM120 RTX PRO 6000 Blackwell); #754: ignition benchmark
#     capture groups on dedicated streams (the PyTorch 2.14.1 cuBLAS workspace
#     clobber); #861: Jinja checkpoint hints survive mapping .get() and
#     first/last
#   - FlashInfer #276: the DSA indexer no longer deadlocks when shared paged
#     scratch holds non-zero bytes (the GPU-hang class); #262: SM120 mamba_ssd
#     vectorization and PDL; #280: the compact-N64 W4A8 silent-corruption fix;
#     #278: the MXFP4-CSF A16 scale clamp
# v18's own history (the 2026-11-27..30 row-sharded prefill pins, Hyperflare
# v0.5.0, FlashInfer #113/#154/#183) is in git and the v18 runbook; v18 keeps
# that shape. Pinning commits, not branches, means upstream moving on cannot
# change what this profile builds.

# NVIDIA/hyperflare-inference: ignition (preparation), heliopause and the native
# flare server, all three from this one commit: the v0.7.2 release (2026-12-08
# 17:03Z; the tag object is 077f925e, this is the commit it names). Newer than
# the commit recipes main locks (below); the Dockerfile re-locks onto this one.
V18_HYPERFLARE_INFERENCE_COMMIT="6c4fef4076fb52045cd1395552bcf4d3b9256ed8"
# What recipes main's own lock pins (Hyperflare main 2026-12-08 17:41Z, #867 —
# the disk-restore wait fix; inert here, no --prefix-cache-disk), kept so the
# contract can show the override.
V18_RECIPES_LOCKED_HYPERFLARE_INFERENCE_COMMIT="31e273c80282ba5792a7496b56792bd1ea11bf6d"
# local-inference-lab/hyperflare-recipes main 2026-12-08: the v18 pin's recipes
# plus the GLM #107/#172/#173/#174 work, deepseek41's unified TP1/2/4 exports
# (#218/#168/#254; inert for GLM), and the lock moved to Hyperflare 31e273c8
# and FlashInfer 1350807a.
V18_RECIPES_COMMIT="b4d815a7c91bf691d3b7035f8de19ecf0a8ac280"
# local-inference-lab/flashinfer main 2026-12-08: #276 (the DSA indexer
# shared-scratch deadlock), #262 (SM120 mamba_ssd vectorization + PDL), #283
# (MLA MXFP8 WO fusion; DSV4/DSV41, inert for GLM's KDA), #278/#280 correctness
# fixes; the commit recipes b4d815a7 locks.
V18_FLASHINFER_COMMIT="1350807a0808dea317abb30d387a6503e893d401"

# Local patches the image applies over the recipes commit, in name order, from
# patches/recipes/ beside this file (the build context). The pin is the sha256 of
# their concatenated bytes (v18_patches_digest): the build script, the Dockerfile and
# the image label all check it, and the unit test recomputes it, so a patch cannot
# change without this line, the tag and the label changing with it.
#   0001-glm53-host-embedding.patch  --host-embedding: the 1.18 GiB/GPU token
#     embedding in core-mapped host memory (the patch header has the why and the
#     measurement); exported by default (EMBEDDING=host)
#   0002-glm53-row-shard-headroom.patch  --row-shard-headroom: the planner's chunk
#     headroom priced at prefill_chunk / TP rows under row-sharded attention, the
#     opt-in that lets PREFILL=rowshard export at TP2 (measured, not derived: the
#     header says why)
V18_RECIPES_PATCHES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/patches/recipes"
V18_RECIPES_PATCHES_DIGEST="63c17b8de65c1a8473585f76b953bd95b56c8e0c9c60c4245b8f223913e444f2"

# The image tag names all three sources (short ids), the patch set and the CUDA toolkit.
V18_IMAGE="peterstorm/glm53-hyperflare-upstream:hfi${V18_HYPERFLARE_INFERENCE_COMMIT:0:8}-hfr${V18_RECIPES_COMMIT:0:8}-fi${V18_FLASHINFER_COMMIT:0:8}-rp${V18_RECIPES_PATCHES_DIGEST:0:8}-cu132"

# The checkpoints. v18 exports the Hyperflare GLM-5.3 variants v16's profiles
# serve. hyperflare-variants.sh owns what a variant is: its checkpoint directory
# (which ignition uses as the model name), the build receipt a built one carries,
# its provenance. v16 is nvidia/GLM-5.3-Flash-FP4-Local as downloaded; uncensored
# is dealignai's build converted into v16's storage. Each variant gets its own v18
# container and served id (v18_variant_container, v18_variant_served); the state
# root, and so the core store, is shared, and receipts are per variant and mode.
# shellcheck source=scripts/inference/glm53/hyperflare-variants.sh
source "$(dirname "${BASH_SOURCE[0]}")/../hyperflare-variants.sh"
V18_VARIANTS=(v16 uncensored)
V18_CHECKPOINT="nvidia/GLM-5.3-Flash-FP4-Local@76348ddb2be2e35e39ecfc00e75dc07703f4f3d5"
# The default state root (flare-home/, core receipts, logs). Export and run take it
# from here, so they cannot disagree about where cores live; V18_ROOT overrides it.
# On the second NVMe, where every v18 core was exported (rpool has no room for them).
V18_DEFAULT_ROOT="/models/nvme2/glm53-hyperflare-v18"

# The local development signing key v16's export minted (sha256 of its ed25519
# public key). The v18 export seeds its own state root with a copy of that key,
# so v18 cores are signed by the key the operator accepted on 2026-11-14.
V18_SIGNING_KEY_FINGERPRINT="f2bca6f9fd072391b10fc6fbd7c2cafd2e0e518fde57e0b05f2d48a22ef1e052"

# Image label keys, in the order v18_image_labels_format prints them.
V18_LABEL_HFI="ai.peterstorm.inference.hyperflare-commit"
V18_LABEL_HFR="ai.peterstorm.inference.recipes-commit"
V18_LABEL_FI="ai.peterstorm.inference.flashinfer-commit"
V18_LABEL_RP="ai.peterstorm.inference.recipes-patches"

# v18_image_labels_format: the docker inspect --format string that prints the
# three source labels and the patch-set label on one line, space-separated.
v18_image_labels_format() {
  printf '{{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}} {{index .Config.Labels "%s"}}' \
    "$V18_LABEL_HFI" "$V18_LABEL_HFR" "$V18_LABEL_FI" "$V18_LABEL_RP"
}

# v18_image_matches_pins "HFI HFR FI RP": status 0 when an image's four labels are
# exactly the pins; otherwise status 1 and the first mismatch on stdout. An image
# built before the patch set has no fourth label and is refused by name. Pure.
v18_image_matches_pins() {
  local hfi hfr flashinfer patches extra
  read -r hfi hfr flashinfer patches extra <<<"$1"
  if [ -n "$extra" ]; then echo "unexpected label text '$extra'"; return 1; fi
  if [ "$hfi" != "$V18_HYPERFLARE_INFERENCE_COMMIT" ]; then
    echo "hyperflare-inference ${hfi:-<none>}, expected $V18_HYPERFLARE_INFERENCE_COMMIT"; return 1
  fi
  if [ "$hfr" != "$V18_RECIPES_COMMIT" ]; then
    echo "hyperflare-recipes ${hfr:-<none>}, expected $V18_RECIPES_COMMIT"; return 1
  fi
  if [ "$flashinfer" != "$V18_FLASHINFER_COMMIT" ]; then
    echo "flashinfer ${flashinfer:-<none>}, expected $V18_FLASHINFER_COMMIT"; return 1
  fi
  if [ "$patches" != "$V18_RECIPES_PATCHES_DIGEST" ]; then
    echo "recipes patches ${patches:-<none>}, expected $V18_RECIPES_PATCHES_DIGEST"; return 1
  fi
}

# v18_patches_digest DIR: the sha256 of DIR's *.patch files concatenated in byte
# order of their names (the order the Dockerfile applies them); status 1 when DIR
# has none. Reads the files, nothing else.
v18_patches_digest() {
  local LC_ALL=C
  local files=("$1"/*.patch)
  [ -f "${files[0]}" ] || return 1
  cat -- "${files[@]}" | sha256sum | cut -d' ' -f1
}

# Where a v18 export keeps the token embedding (patches/recipes/0001):
#   host    (default) core-mapped host memory, --host-embedding: 1.18 GiB more
#           KV room per GPU at TP2
#   device  upstream's placement, replicated in each GPU's memory
V18_EMBEDDINGS=(host device)

# v18_embedding_flags PLACEMENT: the export flags the placement adds, one per line;
# status 1 for an unknown placement. Pure.
v18_embedding_flags() {
  case "$1" in
    host) echo --host-embedding ;;
    device) ;;
    *) return 1 ;;
  esac
}

# v18_resolve_embedding PLACEMENT: PLACEMENT itself when known, else status 2 with
# the known placements on stderr (the form every launcher's top level wants).
v18_resolve_embedding() {
  v18_embedding_flags "$1" >/dev/null 2>&1 || {
    echo "error: unknown EMBEDDING '$1' (known: ${V18_EMBEDDINGS[*]})" >&2
    return 2
  }
  echo "$1"
}

# The three prefill modes a v18 core is exported in. Each is its own core and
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
V18_PREFILL_MODES=(rowshard pipelined baseline)

# The smallest prefill graph that runs row-sharded attention over PCIe (PR #55),
# and the smallest that pipelines (glm53/stack.py PIPELINED_PREFILL_TOKENS).
V18_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE=12288
V18_PIPELINED_PREFILL_MIN_TOKENS=2048

# v18_prefill_chunk MODE: the prefill chunk size the mode exports with; status 1
# for an unknown mode. Pure.
v18_prefill_chunk() {
  case "$1" in
    rowshard) echo "$V18_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE" ;;
    pipelined) echo 8192 ;;
    baseline) echo 4096 ;;
    *) return 1 ;;
  esac
}

# v18_prefill_flags MODE: the ignition export flags the mode adds, one per line
# (none for baseline); status 1 for an unknown mode. Pure.
v18_prefill_flags() {
  case "$1" in
    rowshard) printf '%s\n' --row-shard-prefill --row-shard-attention --row-shard-headroom ;;
    pipelined) printf '%s\n' --row-shard-prefill ;;
    baseline) ;;
    *) return 1 ;;
  esac
}

# v18_prefill_capacity MODE: "VISION CONC", the image input (1 or 0) and slot count
# the mode exports at unless VISION/CONC say otherwise; status 1 for an unknown mode.
# rowshard fits TP2 on 96 GB GPUs only text-only at four slots: at CONC=5, 6 and 8
# sequence.kda_prefill.segment has no configuration within the 304 MiB tuning
# scratch the headroom patch leaves (measured 2026-11-29). Pure.
v18_prefill_capacity() {
  case "$1" in
    rowshard) echo "0 4" ;;
    pipelined | baseline) echo "1 8" ;;
    *) return 1 ;;
  esac
}

# v18_resolve_prefill MODE: MODE itself for a known mode, else status 2 with the
# known modes on stderr (the form every launcher's top level wants).
v18_resolve_prefill() {
  v18_prefill_chunk "$1" >/dev/null 2>&1 || {
    echo "error: unknown PREFILL '$1' (known: ${V18_PREFILL_MODES[*]})" >&2
    return 2
  }
  echo "$1"
}

# v18_resolve_variant VARIANT: VARIANT itself when v18 serves it, else status 2
# with the variants it serves on stderr (the form every launcher's top level wants).
v18_resolve_variant() {
  local known
  for known in "${V18_VARIANTS[@]}"; do
    if [ "$1" = "$known" ]; then echo "$1"; return 0; fi
  done
  echo "error: unknown VARIANT '$1' (known: ${V18_VARIANTS[*]})" >&2
  return 2
}

# v18_variant_container VARIANT / v18_variant_served VARIANT: the container and
# served id. v16 keeps the profile's plain names; another variant appends its
# own, as v16's profiles name glm53-flash-hyperflare-tp2-uncensored. Status 1 for
# a variant v18 does not serve. Pure.
v18_variant_container() {
  v18_resolve_variant "$1" >/dev/null 2>&1 || return 1
  if [ "$1" = v16 ]; then echo glm53-flash-hyperflare-tp2-v18; else echo "glm53-flash-hyperflare-tp2-v18-$1"; fi
}
v18_variant_served() {
  v18_resolve_variant "$1" >/dev/null 2>&1 || return 1
  if [ "$1" = v16 ]; then echo glm-5.3-flash-hyperflare-tp2-v18; else echo "glm-5.3-flash-hyperflare-tp2-v18-$1"; fi
}

# v18_profile VARIANT PREFILL: "<variant>-<prefill>", the name a core receipt, a
# boot receipt and an export log carry; status 1 unless both exist. Pure.
v18_profile() {
  { v18_resolve_variant "$1" && v18_prefill_chunk "$2"; } >/dev/null 2>&1 || return 1
  echo "$1-$2"
}

# v18_entry_from_export_log MODEL < LOG: the cache entry an ignition export
# published, from its last "Exported cache entry: <path>/MODEL/VERSION" line
# (ignition/cli/serve.py prints it); status 1 when the log has none for MODEL.
# VERSION is whatever the exporter chose: one path segment of [A-Za-z0-9._-]. Pure.
v18_entry_from_export_log() {
  local entry
  entry="$(sed -nE "s|^Exported cache entry: (/.*/$1/[A-Za-z0-9._-]+)/?\$|\\1|p" | tail -1)"
  [ -n "$entry" ] || return 1
  echo "$entry"
}

# v18_core_of_entry ENTRY: the "MODEL@VERSION" name flare run accepts for a
# cache entry path .../MODEL/VERSION. Pure.
v18_core_of_entry() {
  local version="${1##*/}" parent="${1%/*}"
  echo "${parent##*/}@$version"
}

# v18_receipt_core MODEL PREFILL < RECEIPT: the core a v18 export receipt names,
# parsed and checked once: status 1 with the reason on stdout unless the receipt
# names exactly one MODEL@VERSION core exported in PREFILL mode from the three pinned
# sources. A core carries kernels and graphs compiled from those sources, so one from
# an earlier pin is refused rather than served under today's labels. The recipes
# patch set is not part of it: the patches shape the export plan (host embedding,
# row-shard headroom), and the core's plan is the core's own. Pure.
v18_receipt_core() {
  local receipt core prefill source pinned exported
  receipt="$(cat)"
  core="$(sed -n 's/^core=//p' <<<"$receipt")"
  prefill="$(sed -n 's/^prefill=//p' <<<"$receipt")"
  if [ "$(grep -c '^core=' <<<"$receipt")" != 1 ]; then echo "the receipt must name exactly one core"; return 1; fi
  if ! [[ "$core" =~ ^"$1"@[A-Za-z0-9._-]+$ ]]; then echo "the receipt names core '$core', expected $1@<version>"; return 1; fi
  if [ "$prefill" != "$2" ]; then echo "the receipt is for prefill '${prefill:-<none>}', expected $2"; return 1; fi
  for source in hyperflare_inference:"$V18_HYPERFLARE_INFERENCE_COMMIT" recipes:"$V18_RECIPES_COMMIT" \
                flashinfer:"$V18_FLASHINFER_COMMIT"; do
    pinned="${source#*:}" source="${source%%:*}"
    exported="$(sed -n "s/^$source=//p" <<<"$receipt")"
    if [ "$exported" != "$pinned" ]; then
      echo "the core was exported from $source ${exported:-<none>}, expected $pinned; re-export it"; return 1
    fi
  done
  echo "$core"
}
