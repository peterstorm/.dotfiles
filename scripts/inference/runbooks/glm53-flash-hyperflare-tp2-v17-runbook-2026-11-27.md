# GLM-5.3 v17 — upstream Hyperflare + row-sharded prefill, 2026-11-27 (the GLM primaries since 2026-12-01)

## What it is

The `glm` and `uncensored` **primaries since 2026-12-01** (a test profile before; see
"Primary (2026-12-01)"). v17 serves the same checkpoints as v16's profiles through
**upstream** NVIDIA Hyperflare instead of the AzallazA fork they run. `VARIANT`
picks the checkpoint (`hyperflare-variants.sh`):
- `v16` (default):
  `nvidia/GLM-5.3-Flash-FP4-Local@76348ddb2be2e35e39ecfc00e75dc07703f4f3d5`, the
  `glm53-fp4-local` directory.
- `uncensored`: dealignai's build, converted into v16's storage
  (`glm53-uncensored`, see "Variant: uncensored" below).

It adds the Local Inference Lab work below. Both PRs were open at the first two pins
and merged on 2026-11-28; the third pin is the three mains, and the fourth (2026-11-30)
is Hyperflare's v0.5.0 release with the recipes/FlashInfer pair recipes main then locked.

- **hyperflare-recipes PR #55**, "GLM-5.3 TP2/TP4 row-sharded prefill, ZeRO-3 weight
  gather & MXFP8 attention". It adds `--row-shard-prefill` and `--row-shard-attention` to
  the GLM-5.3 recipe. On TP2/TP4, eligible prefill graphs run attention row-sharded across
  the GPUs, gathering attention weights on the fly. **Over PCIe that takes graphs of
  12,288+ tokens** (`ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE`; 4,096/8,192 are the RoCE
  thresholds). Smaller graphs stay head-sharded.
- **FlashInfer PR #151**: the b12x kernels PR #55 needs.
  - KDA segment summarize/finalize
  - GLM `ARBITRARY_FP32` prefill MLA fusion
  - cooperative MoE SM reservation
  - high-priority PCIe DMA streams

The question v17 answers: does row-sharded prefill speed up long-context TTFT on our
2× RTX PRO 6000 PCIe TP2 box, and at what cost in decode and KV room? The PRs' numbers
are for other hardware. **Answer (2026-11-29, "Results" below):** yes. The default
`PREFILL=pipelined` with the host embedding prefills **+19–20% faster than v16** with
equal decode and 5% more KV. Full row-sharded attention (`PREFILL=rowshard`, with the
local patch 0002) is a further +6–8%, but at TP2 it fits only without images and at four
slots, the most that tune (CONC=5, 6 and 8 do not).

How v17 sits beside v16:
- It is not in `hyperflare-variants.sh`: it derives its container and id from v16's
  variants in its own `pins.sh`.
- It has its own container, served id, image and state root.
- Since 2026-12-01 `switch-primary.sh` starts it for `glm` and `uncensored`, and
  `pi/models.json` offers both ids. v16's profiles are the rollback; see "Primary (2026-12-01)".

| | v16 | uncensored |
|---|---|---|
| container | `glm53-flash-hyperflare-tp2-v17` | `glm53-flash-hyperflare-tp2-v17-uncensored` |
| served id | `glm-5.3-flash-hyperflare-tp2-v17` | `glm-5.3-flash-hyperflare-tp2-v17-uncensored` |
| checkpoint dir | `glm53-fp4-local/` (gate: the downloader's `--verify`) | `glm53-uncensored/` (gate: `convert-receipt.json`) |

| | |
|---|---|
| image | `peterstorm/glm53-hyperflare-upstream:hfi0a8c20f4-hfr18c9055e-fi86c9f67a-rpdf219453-cu131` (fourth pin plus local patches 0001–0002, set `df219453`: the same diffs as `d4551650` under headers naming the new recipes commit, 2026-11-30). Before it: `hfi19c098c8-hfr72494813-fi335459b2-rpd4551650` (third pin, 2026-11-29; the 0001-only image was `rped891f12`) |
| state root | `V17_ROOT`, default `/models/nvme2/glm53-hyperflare-v17` (pins.sh `V17_DEFAULT_ROOT`; the rpool path it named before 2026-11-29 never existed): `flare-home/` (shared by both variants), `core-<variant>-<prefill>.txt`, export logs |
| checkpoints | `CKPT_ROOT`, default `/models/nvme2/glm53-hyperflare` (v16's, `HYPERFLARE_CHECKPOINT_ROOT` in hyperflare-variants.sh) |
| core receipts | `v17_receipt_core` refuses a core whose receipt names other Hyperflare, recipes or FlashInfer commits than the pins (a re-pin needs a re-export). An earlier recipes patch set still serves: the patches shape the export plan only, and the container's `core-recipes-patches` label names the core's |
| switching | the switch accepts a running v17 container only when it carries every label `run-…-v17.sh --identity` prints (package, prefill, embedding, scheduler, prefix cache, PCIe check, patch sets), so `PREFILL=baseline … start` over a pipelined container replaces it instead of promoting it under the baseline receipt |
| pins | `scripts/inference/glm53/glm53-v17-hyperflare/pins.sh`, the only place a commit or the patch-set digest is written |
| local patches | `glm53-v17-hyperflare/patches/recipes/*.patch`, applied over the recipes pin, pinned by sha256 (see "Local patch: host embedding") |
| contract | `tests/glm53-flash-hyperflare-tp2-v17-contract.sh`, `tests/glm53-v17-hyperflare-unit.sh` |

## Pins, and why each is what it is

| source | commit | why |
|---|---|---|
| NVIDIA/hyperflare-inference (ignition, heliopause, `flare`) | `0a8c20f4443229d2292853f9477886911e5f00c6` | the v0.5.0 release, 2026-11-30 02:39Z (the tag object is `45fca7cf`). Over the third pin's `19c098c8` it adds v0.4.4's export-corruption, tool-argument and prefix-cache fixes and v0.5.0's speculation and checkpoint work (see "Fourth pin") |
| local-inference-lab/hyperflare-recipes | `18c9055ed5d9871373c366d8c2b8e9f3070d5f3c` | main 2026-11-30 02:16Z: the third pin plus DS4.1/Qwen3.8 work (`recipes/glm53` unchanged), shared component changes, #94 (copy/history drafts removed), lock on FlashInfer `86c9f67a` |
| local-inference-lab/flashinfer | `86c9f67a2d75cf0f7af9707526bc8311829dcc01` | main 2026-11-30 02:08Z: the third pin plus #183 (PCIe collective, TC-GEMV and MLA fixes), #180, #170 and the DS4.1 gb202-preview tuning; the commit recipes `18c9055e` locks |

The pins above are the fourth set. The first three and why each was replaced are in
"Re-pin", "Third pin" and "Fourth pin" below. Pinning commits, not branches, means upstream moving on
cannot change what this profile builds. A move is a pins.sh edit plus a rebuild. The
contract then fails until the new commits are also written into it, which is deliberate.

### The stale recipes lock (finding)

On the first pin (2026-11-27), the recipes' `uv.lock` resolved ignition and heliopause to
`425ab2d4696caee841b1fc8165ff8d806a5af7e9` (2026-11-23), on PR #55's head and on recipes
main alike. That commit has no `ignition.parameters` module, yet every recipe has imported
it since recipes #54 (2026-11-26). An image built with `uv sync --locked` as the repo stood
would have failed at the first `ignition` call. The rebased head's lock names
`5adb27f259d340231c384ed668bd68e2abc313c5`, which works but is four commits behind the
`c9935887` the PR was validated with. Either way the lock is not the authority; the pins
are. So the Dockerfile re-locks:

1. **ignition**: the recipes' root `[tool.uv.sources]` entry moves from `branch = "main"`
   to `rev = <pin>`. heliopause is a path dependency inside hyperflare-inference, so it
   follows.
2. **flashinfer-python**: the recipes do **not** declare it. It arrives through
   `ignition[prepare]` as `flashinfer-python[b12x]`, and ignition's own pyproject sources it
   from `branch = "main"`. uv honours that source for the transitive requirement. The
   recipes' root flashinfer source is therefore inert. The first build (2026-11-27) proved
   it: with the root source rewritten to PR #151's rev, the lock still resolved FlashInfer
   main `8bdfd6c9`. The fix deletes the inert line and adds
   `[tool.uv] override-dependencies = ["flashinfer-python[b12x] @ git+…flashinfer.git@<pin>"]`.
   An override replaces every declaration of a package, transitive ones included. The
   `[b12x]` extra is kept because the override replaces ignition's requirement whole.
3. `uv lock` re-resolves, and the build then asserts that every hyperflare-inference and
   flashinfer source in the lock is exactly the pin. These asserts caught item 2. Without
   them the image would have built on FlashInfer main and the A/B would have compared
   nothing.
4. The version moves the re-lock made are written to `/opt/hyperflare-recipes/relock.diff`
   in the image. Read it with
   `docker run --rm --entrypoint cat <image> /opt/hyperflare-recipes/relock.diff`.
5. Then `uv sync --locked --extra test`. The image verifies three things:
   - PR #151's `kda_prefill.segment_summarize` / `segment_finalize` import
   - `Glm53Parameters` has `row_shard_prefill` and `row_shard_attention`
   - `ignition export --help` runs

## How it differs from v16

| | v16 | v17 |
|---|---|---|
| engine | AzallazA fork `ac9136b0` (+ tp3 patches, b12x overlay `85ea6e76`, which lacks FlashInfer #113) | upstream Hyperflare v0.5.0 `0a8c20f4` with recipes `18c9055e` / FlashInfer `86c9f67a` (PRs #55 and #151 merged; carries #113, #154 and #183) |
| export entry | vendored `export-glm-tp2.sh` | `python -m hyperflare_recipes.cli export` from the recipes' venv (not `.venv/bin/ignition`; see "Export entry point") |
| prefill | head-sharded, 4096-token chunks | `PREFILL=pipelined` (default): `--row-shard-prefill` alone, 8192 chunks; `PREFILL=rowshard`: both row-shard flags plus `--row-shard-headroom` (patch 0002), 12288 chunks, text-only at four slots (`VISION=0 CONC=4` by default); `PREFILL=baseline`: no flags, 4096 chunks |
| scheduler | `interactive` (the fork's TTFT guard) | `balanced` (default) or `throughput`. Upstream has no `interactive`; the run script refuses it |
| host embedding | fork feature | the local recipes patch 0001, `EMBEDDING=host` (default): the same 1.18 GiB/GPU out of VRAM |
| vision staging | fork-only, keeps the tower out of VRAM | upstream keeps the vision tower in VRAM. `VISION=0` (`--language-model-only`) is the fallback |
| PCIe preflight | none | `flare run` refuses TP>1 unless `flare doctor` passes; desktop needs `PCIE_PERF_CHECK=bypass` (see "PCIe performance preflight") |
| core naming | receipt `package-<variant>.txt`, `model@gb202-tp2-<stamp>` | receipt `core-<variant>-<prefill>.txt`, whatever `model@<version>` the exporter printed (`Exported cache entry:` line) |
| signing key | minted by the first export | the same key: the v17 export seeds `V17_ROOT/flare-home/.config/flare` from v16's (`install -m 600`, never overwrites, `cmp`-checked), so the pinned fingerprint `f2bca6f9…` the operator accepted on 2026-11-14 still applies |
| metrics | `:8011` bridge | the same bridge: upstream Helios still exports every `flare_*` series it reads |

Shared rather than copied:
- **`hyperflare-switch.sh`**, the switch transaction. Launch at `--restart no`; accept on
  health, the authenticated exact id, a decoded `ready` and the bridge; record the boot
  receipt; promote; roll back on any failure.
- **`hyperflare-workstation.sh`**, the workstation gates:
  - ComfyUI is not running
  - two 97 GB+ RTX PRO 6000s, idle, at the declared `gpuPowerLimitWatts`
  - `:8000` is free

v16's switcher and run script were refactored onto the same two libraries in this change,
so a fix to acceptance reaches both profiles.

## Procedure

### Disk (resolved 2026-11-28)

Each variant's export needs about **350 GiB** at peak:
- ~165 GiB checkpoint (both variants' shards were deleted on 2026-11-16, see
  `archive-receipt-*-shards.json`, and must be rebuilt)
- ~170 GiB core
- ~20 GiB image

Desktop's `rpool` had 31 GiB free. The second NVMe (`/models/nvme2`, XFS, 1.2 TiB free
after the Store replicas) takes everything:

```
export CKPT_ROOT=/models/nvme2/glm53-hyperflare V17_ROOT=/models/nvme2/glm53-hyperflare-v17
```

XFS has reflinks (`reflink=1`), so the converter clones the shards it does not change,
as it did on ZFS.

### Steps

1. **Build** (no GPU; safe while a primary serves):
   `scripts/inference/glm53/build-glm53-flash-hyperflare-tp2-v17-image.sh`.
   - It refuses when the Docker root has under `MIN_FREE_GIB` (30) free.
   - Caches live in tmpfs mounts and never land in a layer.
   - It refuses when `patches/recipes/` does not hash to `V17_RECIPES_PATCHES_DIGEST`.
   - It ends `IMAGE OK: <image>` after checking the four labels (three commits and the
     patch-set digest) against pins.sh and running `flare --version`.
2. **Roots** on the second NVMe (above).
3. **Re-download the checkpoint** (no GPU):
   `ROOT_HOST="$CKPT_ROOT" scripts/inference/glm53/download-glm53-flash-hyperflare-tp2-v16-checkpoint.sh --wait`.
   It is the same pinned revision and the same verifier v16 uses. Pointing v16 at it
   later is a `ROOT_HOST` away.
   - For `uncensored`, also download and convert its source (no GPU; "Variant:
     uncensored" below).
4. **Export the cores** (needs **both GPUs idle**: stop the primary first; the script
   never stops anything):

   ```
   scripts/inference/glm53/export-glm53-flash-hyperflare-tp2-v17.sh                 # v16, pipelined, host embedding
   VARIANT=uncensored scripts/inference/glm53/export-glm53-flash-hyperflare-tp2-v17.sh
   PREFILL=baseline scripts/inference/glm53/export-glm53-flash-hyperflare-tp2-v17.sh # the A/B control
   ```

   The prefill A/B runs on `v16` only: the prefill path does not depend on the weights.
   `EMBEDDING=device` exports upstream's placement, for an A/B of the patch.

   Gates, in order:
   - uid 1000
   - the checkpoint: `--verify` for `v16`, `config.json` plus `convert-receipt.json`
     for `uncensored`
   - image labels
   - free disk ≥ 1.1× checkpoint size
   - signing key seeded and identical to v16's
   - GPUs idle

   Each export writes `V17_ROOT/core-<variant>-<prefill>.txt` and ends with `CORE OK: …`.
   `CONC=8` is the release capacity of `pipelined` and `baseline`; `rowshard` defaults to
   `VISION=0 CONC=4`, the largest that tunes (`v17_prefill_capacity`). Use `VISION=0`
   if the vision tower leaves too little KV. A cold export took ~40 min on desktop; with the tuning cache warm, a re-export of
   the same shapes takes ~11 min.
5. **Serve**: `PCIE_PERF_CHECK=bypass scripts/inference/glm53/switch-glm53-hyperflare-tp2-v17.sh start`
   (add `VARIANT=uncensored` for the uncensored core, `PREFILL=` for another mode).
   This is the same transaction as v16. The boot receipt is
   `~/.local/state/glm53/flash-hyperflare-tp2-v17-<variant>-<prefill>-boot-receipt.txt`.
   `--preflight` on the run script checks image, receipt and core without touching the
   GPUs. `SCHEDULER=throughput` and `PREFIX_CACHE` are run-time knobs.
6. **Benchmark** each mode with the same probe and settings used for v16. Stop reclaw
   first (`systemctl --user stop reclaw.service` on the homelab host: a user unit), or
   its traffic lands in the numbers:

   ```
   P=scripts/inference/shared/probe-hyperflare-throughput.py
   python3 $P --rounds c1,c4,c8,prefill --prefill-sentences 750 --retries 12 --out <dir>/<mode>-22k.json
   python3 $P --rounds prefill --prefill-sentences 2800 --retries 8 --out <dir>/<mode>-80k.json
   python3 $P --rounds prefill --prefill-sentences 5600 --retries 8 --out <dir>/<mode>-160k.json
   ```

   - Then `switch-glm53-hyperflare-tp2-v17.sh stop`, switch to the other mode
     (`PREFILL=baseline … start`), and rerun the same probe commands.
   - Compare prefill tok/s (the PR's claim) against c1/c4/c8 decode tok/s and MTP
     acceptance, and the `Allocate cache` KV lines in the container logs.
   - The receipts of the 2026-11-29 runs are in `/models/nvme2/bench/v17/` on desktop.
7. **Back to the primary's core** after a `baseline` or `rowshard` run: switch-primary reads
   v17's container as its `glm`/`uncensored` primary whatever mode it serves, so
   `switch-primary.sh glm` is a no-op there. Restart with the primary's settings instead;
   the `--identity` labels differ, so the switch relaunches:
   `PREFILL=pipelined PCIE_PERF_CHECK=bypass switch-glm53-hyperflare-tp2-v17.sh start`
   (add `VARIANT=uncensored` for that primary).

## First build on desktop (2026-11-27)

- **Attempt 1 failed** at the lock assert: FlashInfer stayed on main. This is the
  transitive-source finding above. The uv override fixed it.
- **Attempt 2** reported `IMAGE OK`. The image is
  `sha256:8bebc22b01b2097136c3ffd421ec2ea55069229b3b4b364d552760cd5f08df67`, 15 GB, and
  reports `flare 0.0.0`.
  - The lock's sources are exactly `hyperflare-inference.git?rev=6d74db3a…#6d74db3a…` and
    `flashinfer.git?rev=82f23e5e…#82f23e5e…`. The override is recorded in the lock's
    `[manifest] overrides`.
  - **`relock.diff` is empty**: re-locking moved no package version, only the two git
    sources.
  - The in-image checks passed: PR #151's KDA segment kernels import, PR #55's row-shard
    parameters exist, and `ignition export --help` runs.
- While building, v16 kept serving. Afterwards `rpool` had 35 GB free.
- That image (`hfi6d74db3a-hfr3009ec52-fi82f23e5e`) was superseded before any core was
  exported from it (see Re-pin).

## Re-pin (2026-11-28)

The first pin had three problems.

1. **PR #55 at `3009ec52` had a bug.** It was the head before
   `fix(glm53): fix ZeRO-3 KDA template corruption, collective ordering, …` (2026-11-27
   19:00Z). A rowshard core exported from it was likely broken.
2. **It missed main's 11-27 merges.** Both PRs sat on older bases, so v17 lacked:
   - recipes #46 and #49 (tagged `deepseek41, glm53`: decode launch/reduction wins,
     prefill collective overlap)
   - FlashInfer #146–#149 (SM120 W4A8 MoE, mHC AllReduce, `bf16_gemv` vocabulary)
   - Hyperflare #555–#557 (batch capacities 6/12/24, lock-free TP dispatch, prepared
     all-to-all)
3. **Its chunk was too small for PCIe.** The rebased PR thresholds row-sharded attention
   by transport. On PCIe it engages at **12,288** tokens, so the first pin's 8,192-token
   chunk would have kept attention head-sharded, and the A/B would have measured only the
   row-sharded MLP/residual path.

On 2026-11-28 both PRs were rebased onto main:
- PR #55 became `71c9830c` on `d1376bb4`, squashed with recipes #64 (MXFP8 attention).
- PR #151 became `6d2f90c8` on `5d2a7107`.

The PR states it was "paired with flashinfer#151 and hyperflare-inference@c9935887", so
that is the Hyperflare pin. Its validation is **TP4 only**, at `prefill12288`:
- 22,192 prefill tok/s with MXFP8 attention, 19,908 on FP4-Local
- decode 139–144 tok/s

TP2 on this box is our own experiment. The rowshard chunk is now 12,288 (pins.sh
`V17_ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE`, pinned by the unit test).

**Rebuilt on desktop (2026-11-28): `IMAGE OK`.**
- Image `sha256:72153189efda02b868cd0d6d6f9d716f35a5f1fb2a715789f04ab7561019e4f8`, 15 GB.
- The lock's sources are exactly the three pins (`rev=c9935887…`, heliopause with it, and
  `rev=6d2f90c8…`).
- `relock.diff` is empty again.
- The recipes checkout is at `71c9830c`, and its `glm53/stack.py` has
  `ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE = 12288`.
- v16 kept serving. The first image was removed, and `rpool` has 31 GB free.

Not taken: PR #55's optional MXFP8 attention. It needs an offline-quantized checkpoint
(`scripts/quantize_glm53_attention.py`), and it is a third variable. A later mode, if the
row-shard A/B is worth pursuing.

## Third pin (2026-11-28 evening)

Both PRs merged that afternoon:
- recipes #55 as merge `91f21d69`, the second pin's tree
- FlashInfer #151 squashed as `0ddf1a46`

The second-pin image was never exported from, so v17 moved to the three mains (table
above) before its first core. A core bakes these in, so they need a re-export to reach
a server:

| source | change | why it matters here |
|---|---|---|
| FlashInfer | **#154**: GPU-scope epoch read-before-advance ordering in the PCIe graph collectives | the oneshot/twoshot AllReduce GLM's TP2 decode runs on; a missed epoch is a deadlock |
| FlashInfer | #155 (DS4.1 MXFP4 indexer scratch), #156 (RoCE proxy CPU pinning) | inert for GLM on PCIe |
| Hyperflare | **#550**: restore prefix checkpoints on catalogs without terminal prefill | a repeated long prompt resumes from its checkpoint instead of a full prefill |
| Hyperflare | #568: prefix eviction by age-discounted marginal gain | recent large prefixes survive |
| Hyperflare | #212: checkpoint context ceilings | |
| Hyperflare | `70e0f4a8`: TP startup drain hang, VLM teardown deadlock, InitialState hash bypass | TP2 with the vision tower |
| Hyperflare | #573: tool calls whose closing tag is cut at EOS | |
| Hyperflare | #566, #561: Engram disk lanes | inert for GLM |

All three pins carry FlashInfer **#113**, the GLM DCP decode-pool fix (`482f29a8`: a -1
slot wrote page 0). v16's b12x base `85ea6e76` lacks it, and so does every core exported
with it, `uncensored` included.

Lock: recipes main locks Hyperflare `d3d0e783555c023ba742d53ce7c77833df55d0d0` (#212,
before #550). The Dockerfile
re-locks onto `19c098c8` as before, and `V17_RECIPES_LOCKED_HYPERFLARE_INFERENCE_COMMIT`
records `d3d0e783`. The two in-image checks still hold at the new pins:
- `kda_prefill` exports `segment_summarize` and `segment_finalize`
- `glm53/stack.py` has `ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE = 12288` and the row-shard
  parameters

## Fourth pin (2026-11-30)

Hyperflare cut v0.4.4 (2026-11-29) and v0.5.0 (2026-11-30) after the third pin. The
fourth pin is the v0.5.0 commit plus the recipes/FlashInfer pair recipes main locked at
that hour. Every core from the third pin must be re-exported: `v17_receipt_core`
refuses them, and the most important fix lives in the exporter, not the server.

| source | change | why it matters here |
|---|---|---|
| Hyperflare | **a39f6777** (v0.4.4): silent export corruption. The AOT lowering's taint tracking skipped multi-output aten ops (`split`, `chunk`, `unbind`, `topk`, `var_mean`), so Inductor could move a mutation ahead of a read; the cached weight-payload path ignored `initialize == "zero"` and copied dirty post-warmup bytes into `initial-state.safetensors` | a core that passes health checks and decodes wrongly or non-finitely, and payload hashes that differ export to export from the same pins. Re-export to get it |
| Hyperflare | **99339606** (v0.4.4): unconstrained tool-parameter schemas | a parameter whose schema declares no type had its JSON value re-stringified (`["a"]` → `"[\"a\"]"`), GLM's ArgumentTags parser (`tagged.rs`) included |
| Hyperflare | **1a5d4d8c** (v0.4.4): `retain_snapshot` and a peer-exit race | `finish_early()`/`preempt_newest()` could evict every unpinned prefix checkpoint on the GPU; the TP dispatch ring could commit after a peer exited |
| Hyperflare | #613, #582 (v0.5.0) | deferred-prefill checkpoints and shared-page accounting; no prefill split at zero-budget checkpoint anchors |
| Hyperflare | #619, #540, #626 (v0.5.0) | MTP keeps speculating with host-side stop strings; speculation keeps its tuning across idle; speculative reasoning under grammar constraints |
| Hyperflare | #581 (v0.5.0) | exported graphs carry `USE_NODE_PRIORITY`, for FlashInfer #151's high-priority PCIe DMA streams |
| Hyperflare | #618 (v0.5.0): external signed bodies | cores whose rank metadata fits 128 MiB still emit inline bodies; existing cores still load; the signing key is unchanged |
| Hyperflare / recipes | #620 / #94: copy and history drafts removed | v17 exports `--mtp-only`, so nothing it speculates with changes |
| FlashInfer | **#183**: fixes across the 14 PCIe collective kernels, the NVFP4/MXFP8 TC-GEMV and dense MLA | the oneshot/twoshot AllReduce GLM's TP2 decode runs on, the area of #154's deadlock |
| FlashInfer | #180 (DSA indexer deferred-reduce race), #170 (PCIe DMA all_gather forwards from ring scratch) | GLM's DSA layers if they take that indexer; row-shard weight gathers |
| FlashInfer | #165 (decode PDL), the gb202-preview DS4.1 tuning (#158–#169, #171, #181) | PDL is opt-in and not enabled; the rest is DS4.1 or SM121 |

Not taken: Hyperflare main past v0.5.0 (#637 tool-call ids, #644 speculative
calibration, two days old at most) and recipes `4b183337` / FlashInfer `2a07747b`
(RoCE ring AllReduce, SM121 mHC; inert on this box).

The local patches apply unchanged: `recipes/glm53` is identical between `72494813` and
`18c9055e`, and ignition's `planning.HEADROOM_*`, `adjust_headroom_bytes`,
`core_storage.host_allocate`, `provenance.record` and `record_numeric_tensor` are the
same at `0a8c20f4`. Only the headers moved to name the new recipes commit, so the set's
digest is now `df219453`. The recipes' `pyproject.toml` is unchanged, so the re-lock is
the same edit, and recipes main still locks Hyperflare `d3d0e783`.

**Built on desktop (2026-11-30): `IMAGE OK`.**
- Image `sha256:74cbafbab3155fcc769d2987829e486f643525eaf1f45c1f787e6a2c9370a4b9`, 15 GB,
  reporting `flare 0.0.0`.
- The lock asserts passed, so its sources are exactly `rev=0a8c20f4…` (heliopause with
  it) and FlashInfer `rev=86c9f67a…`.
- `relock.diff` is empty a fourth time.
- The first attempt refused for disk (28 GiB free, the build wants 30). The superseded
  pre-patch image `hfi19c098c8-hfr72494813-fi335459b2-cu131` was removed and
  `docker builder prune` freed 16 GB. The `rped891f12` image stays because the stopped
  `…-v17-uncensored` container still names it.
- The third-pin image `rpd4551650` stays too: its cores are the only ones v17 can serve
  until the fourth pin's are exported.
- The `deepseek` primary (`ds41-1017-native`) kept serving throughout; the build needs no
  GPU.

**Cores exported and accepted (2026-11-30).**

| variant / mode | core | export | acceptance (switcher) | KV tokens |
|---|---|---|---|---|
| `v16` pipelined, host embedding | `glm53-fp4-local@gb202-tp2-202611302106` | 58 min cold (b12x re-tuned everything: 0 cached), 9 min warm | healthy, exact model, generates, promoted | 2,342,912 |
| `uncensored` pipelined, host embedding | `glm53-uncensored@gb202-tp2-202611302157` | ~45 min (its shapes tune on their own) | the same | 2,335,232 |

- **Space.** `/models/nvme2` had 71 GiB free and an export needs the checkpoint plus 10%
  (~183 GiB). All eight earlier v17 cores were removed with the owner's approval. The
  fourth-pin image refuses them, and their exporter predates a39f6777. Their receipts are
  in `V17_ROOT/superseded-2026-11-29/`.
  - Removing a core directory frees nothing. Flare keeps payloads in a content-addressed
    `cores/blobs` store and the version directories hardlink into it. `flare models gc`,
    run in the image as uid 1000 with `/flare-home` mounted, is what frees the space: 250
    blobs, 71 → 471 GiB free. Remove a version with `flare models remove MODEL@VERSION`,
    then `gc`.
- **Reproducibility, checked with three `v16` exports from the same pins.**
  - Cold against warm: the cold run keeps one more 2 MiB device allocation per rank
    (tuning). Every later allocation is renumbered, so `initial-state` differs too.
  - Warm against warm: `initial-state.safetensors` (5.1 GB a rank, the state a39f6777's
    zero-init fix concerns) is **byte-identical**, as are the 92 weight payloads.
  - `graphs`, `kernels` and `initial-state-globals` (566 KB) still differ export to export,
    and so does `model.safetensors` (manifest and signature). Compiled artifacts are not
    byte-reproducible. a39f6777 does not claim they are.
  - Only the third export's core was kept.
- **Tool parameters (99339606).** A parameter whose schema declares no type
  (`{"description": "any JSON value"}`) came back as the array `["a","b"]`, not as a
  re-stringified `"[\"a\",\"b\"]"`. Typed `write(path, content)` calls are clean on both
  variants.
- **Benchmark** (`v16`, default mode): the fourth-pin row under Results. Receipts are in
  `/models/nvme2/bench/v17/fourth-pin/`.
  - reclaw was not stopped; the permission check blocked it. It was idle: the server's
    admitted-request counter rose by exactly the probe's own 51 requests, and the probe
    flagged no contaminated round.
- Afterwards both v17 containers were set to `restart=no`, and `deepseek` was relaunched
  as the primary.

## Primary (2026-12-01)

The owner made v17 the `glm` and `uncensored` primaries, replacing v16, both switchable from
Pi's `/switch` ("both versions should be v17 and switchable in /switch in pi").

- **What serves.** `switch-primary.sh` starts `switch-glm53-hyperflare-tp2-v17.sh` with
  `VARIANT=v16|uncensored`, `PREFILL=pipelined` and `PCIE_PERF_CHECK=bypass`, all three
  fixed in the script so nothing inherited from a caller's environment can pick another core.
  The cores are the fourth pin's (`glm53-fp4-local@gb202-tp2-202611302106`,
  `glm53-uncensored@gb202-tp2-202611302157`).
- **Why the bypass.** Desktop fails one `flare doctor` performance check (relaxed ordering
  off; "PCIe performance preflight"), v16 ran with it off as well, and every number in
  "Results" was measured with the bypass. The container carries the choice as a label, and
  the label is part of its `--identity`.
- **Pi.** `pi/models.json` lists `glm-5.3-flash-hyperflare-tp2-v17` and
  `…-v17-uncensored` with v16's limits: 400K context cap, image input, max thinking. Every
  engine answers any id, so a session pinned to a v16 id keeps working, with the same limits.
  ARTEX follows through `/switch`, and its bootstrap env names the v17 id.
- **Rollback to v16.** Revert the primary change (switch-primary's containers, ids and
  switcher; the catalog entries; the contracts), then `switch-primary.sh glm`. v16's
  containers, image (`ac9136b-fi113-cu131`) and packages (`…@gb202-tp2-202611291407`,
  `…@gb202-tp2-202611291427`) are untouched (checked 2026-12-01), and its switcher still
  launches them directly meanwhile: `switch-glm53-hyperflare-tp2-v16.sh start` quiesces
  whatever serves, v17 included, and `switch-primary.sh` then reads v16 as a foreign profile.
- **Not carried over.** v16's `interactive` scheduler (a fork feature: upstream has
  `balanced` and `throughput`), and v16's staged vision tower (v17 keeps it in VRAM, paid
  for by the host embedding).

## Variant: uncensored (2026-11-28)

`VARIANT=uncensored` exports the converted dealignai checkpoint the v16 `uncensored`
primary serves. The procedure and the converter's design are in the v16 runbook, under
"Variant: uncensored". On v17:

- **Container and id:** `glm53-flash-hyperflare-tp2-v17-uncensored` and
  `glm-5.3-flash-hyperflare-tp2-v17-uncensored`. They are in the profile catalog, so
  the switchers stop them, but not in `switch-primary.sh` or Pi's catalog.
- **Loader:** upstream recipes keep the fork's `glm53/weights.py _expert_scales`, which
  requires one gate/up global per expert. That is the invariant the converter folds
  for, so the converted storage targets the same loader contract.
- **Rebuild on the second NVMe.** The 11-16 archive deleted the shards; the receipt chain
  is `convert-receipt.json` v2 ← v1 ← dealignai `745aac2f`.
  1. `ROOT_HOST=/models/nvme2/glm53-hyperflare download-glm53-uncensored-source.sh --wait`
     (~181 GiB). On desktop it is queued behind the base download
     (`~/.local/state/nvme2/queue-uncensored-source.sh`), so the two never share the
     Wi-Fi link.
  2. `glm53-uncensored-convert.py plan | build | verify` with
     `--source …/sources/dealign-uncensored-nvfp4 --base …/glm53-fp4-local
     --out …/glm53-uncensored`. The source is the download, the base is the freshly
     verified v16 checkpoint, and it runs in the v16 image as before. A single build
     from the download yields the current output: the converter is a fixed point, and
     its unit test proves builds from either source byte-identical.
  3. Once `verify` passes, the download can go.

## Results (2026-11-29, desktop, `v16` variant)

All runs are TP2, 400 W per GPU, `SCHEDULER=balanced`, `PCIE_PERF_CHECK=bypass`, with
reclaw stopped, on third-pin cores (image `rpd4551650`). Prefill is prompt tokens over time to first token, in tok/s; decode is
aggregate tok/s. Receipts are in `/models/nvme2/bench/v17/`.

| profile | prefill ~22K | ~80K | ~160K | decode c1 | c4 | c8 | KV tokens |
|---|---|---|---|---|---|---|---|
| v16 (fork, head-sharded) | 9,610 | 9,451 | 9,220 | 178.8 | 382.1 | 433.9 | 2,240,000 |
| v17 baseline (4096 chunks) | 10,042 | 9,963 | 9,637 | 181.1 | 360.3 | 484.1 | 1,993,728 |
| v17 pipelined, device embedding | 11,539 | 11,432 | 11,180 | 173.6 | 354.2 | 490.3 | 1,969,664 |
| **v17 pipelined, host embedding (default)** | **11,398** | **11,333** | **11,092** | **184.4** | **364.8** | **495.5** | **2,342,912** |
| v17 full rowshard, host embedding, VISION=0 CONC=4 (`PREFILL=rowshard`) | 12,320 | 12,046 | 11,787 | 173.4 | 349.6 | — | 1,914,368 |
| **v17 pipelined, host embedding — fourth pin** (2026-11-30, image `rpdf219453`) | **11,323** | **11,235** | **10,974** | **182.1** | **362.3** | **496.7** | **2,342,912** |

The fourth pin is the third's speed: prefill −0.7 to −1.1 % (run-to-run noise),
decode within ±1 %, and the same KV. It is still +18–19 % prefill and +14 % c8 over v16.
What it adds is correctness (a39f6777, 99339606, 1a5d4d8c, FlashInfer #183), not speed.

- **The default beats v16 everywhere it counts:** prefill +18.6% / +19.9% / +20.3%,
  KV +4.6%, c8 decode +14%. c1 and c4 are within MTP-acceptance noise (accept 0.60–0.75
  across runs).
- **The host embedding costs ~1% of prefill and buys 19% of KV** (+373K tokens; shared
  snapshot slots 76 → 90): the gather reads 8 KB per token over PCIe, about 64 MB per
  8192-token chunk.
- **Full row-sharded attention** adds 6–8% prefill over the default, but it loses images
  and half the slots, 18% of the KV and 4–6% of decode, and it exports only with the
  headroom patch below. It is an opt-in mode, not the default. TP4 is the configuration
  upstream qualified.

## Export entry point (finding, 2026-11-29)

The first export ran `.venv/bin/ignition export`. Both hyperflare-inference's ignition and
the recipes package declare an `ignition` console script, and the venv's is upstream's
bare CLI, which registers no recipes. It fails to find `glm53`. The export now runs the
recipes' CLI by module (`python -m hyperflare_recipes.cli export`), and the image build
proves that module's registry holds `glm53`.

## PCIe performance preflight (finding, 2026-11-29)

Upstream `flare run` refuses PCIe TP>1 unless `flare doctor`'s performance checks pass.
Desktop fails one: `NVreg_EnablePCIERelaxedOrderingMode=0`. The NVIDIA options in
`machines/desktop/default.nix` set ForceP2P and friends, not relaxed ordering. v16 runs
the same way, so `PCIE_PERF_CHECK=bypass` passes `--bypass-performance-check`, and every
number above compares the two engines at the same PCIe settings. The default stays
`enforce`, and the container carries the choice as a label
(`ai.peterstorm.inference.pcie-perf-check`). Enabling relaxed ordering is a host change
(modprobe option and reboot) and its own A/B. Desktop has an Xid 79 history, so test it
deliberately.

## Local patch: host embedding (2026-11-29)

`patches/recipes/0001-glm53-host-embedding.patch` adds `--host-embedding` to the GLM-5.3
recipe. GLM replicates its 154,880 × 4096 BF16 token embedding on every rank, which is
1.18 GiB per GPU. v16's fork kept it in host memory; upstream has no such option.

- **How:** the loader reads the embedding straight from the checkpoint file into a
  `core_storage.host_allocate` region. That is mapped, pinned host memory at one address
  for CPU and GPU. The decoder and MTP embedding gathers bind its device view.
- **Why it needs no runtime change:** export snapshots mapped-host allocations into the
  core (heliopause `export/capture.rs`), and `flare run` maps them back at the recorded
  address. The boot log shows it as `Allocate model memory … 2.4 GiB host`: the two
  ranks' embeddings.
- **Why the CPU reads the rows:** `load_tensor` goes through the b12x direct-transfer
  session. That session writes only CUDA device allocations ("batch destination exceeds
  CUDA device allocation"), and its targets come from the persistent device arena.
- **Pinning:** the patch names the recipes commit it applies to. The Dockerfile applies
  every `patches/recipes/*.patch` in name order, with `git apply --check` first, after
  their bytes match `V17_RECIPES_PATCHES_DIGEST`. The digest is a build argument, an
  image label (`ai.peterstorm.inference.recipes-patches`) and part of the tag (`rp<8>`).
  export and run refuse an image without the label; the unit test recomputes the digest.
- **Validated:**
  - served through the switch transaction
  - exact echo of rare tokens across the vocabulary: `Zyx-8841 qwerty Ångström façade
    naïve 東京 🙂`
  - correct code and arithmetic
  - the benchmarks above
- **Placement knob:** `EMBEDDING=device` exports upstream's placement. The receipt
  records `embedding=`, and the container carries it as a label.

## Full rowshard at TP2 (2026-11-29)

As released, `PREFILL=rowshard` (`--row-shard-prefill --row-shard-attention`, 12,288
chunks) **does not export on 2 × 96 GB**. Per GPU:

| run | free after catalog | failed at |
|---|---|---|
| VISION=1 CONC=8 | (catalog OOM) | Construct graph catalog |
| VISION=0 CONC=8 | 1,403 MiB | tuning `norm.mhc`, scratch limit 0 |
| VISION=0 CONC=4 | 1,959 MiB | tuning `norm.mhc`, limit 0 |
| VISION=0 CONC=4, host embedding | 3,167 MiB | tuning `sequence.kda_prefill.segment`, limit 94 MiB |
| VISION=0 CONC=2, host embedding | 3,361 MiB | the same, limit 288 MiB |

- **Why:** the row-shard machinery is sized by the chunk. RowShardExchangeScratch, the
  DMA peer storage, and the MLA/KDA row-shard scratch cost about +3.1 GiB of model state
  and +2.8 GiB of catalog per GPU against the baseline. A smaller chunk does not help:
  under 12,288 tokens PCIe keeps attention head-sharded
  (`ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE`), and that is the pipelined mode.
- **The tuning limit:** `free − headroom − 1 GiB tuning growth − pending persistent`.
  The planner's headroom (ignition `planning.py`) is
  `1 GiB + (chunk − 4096) × 128 KiB`, which is 2 GiB at 12,288. That headroom, not
  concurrency, is why the limit barely moved from CONC=4 to 2.
- **The experiment that exports:** priced the headroom at `chunk / 2` tokens, the rows
  each rank holds under row-sharded attention. It ran as a measurement-only overlay of
  `ignition/planning.py` (the line below), with VISION=0 and CONC=4:

  ```
  -        base = HEADROOM_BYTES + max(0, self.prefill_chunk - HEADROOM_CHUNK_TOKENS) * HEADROOM_CHUNK_TOKEN_BYTES
  +        base = HEADROOM_BYTES + max(0, self.prefill_chunk // 2 - HEADROOM_CHUNK_TOKENS) * HEADROOM_CHUNK_TOKEN_BYTES
  ```

  Tuning, warm-up, graph measurement and a 26-minute cold forward compile passed. The
  core (`glm53-fp4-local@gb202-tp2-202611291235`) served through the switch transaction
  and ran the benchmarks above. Its hand-written receipt is now
  `core-v16-rowshard-experiment.txt` and says `experiment=`.
- **The patch that ships it:** `patches/recipes/0002-glm53-row-shard-headroom.patch` adds
  `--row-shard-headroom` to the recipe (deployment scope; it requires
  `--row-shard-attention`). Through the recipe's `adjust_headroom_bytes` hook, not an
  ignition edit, it prices the chunk headroom at `prefill_chunk / world_size` rows and
  keeps the smaller of that and the planner's own figure. `PREFILL=rowshard` passes it.
  The headroom is **measured, not derived**, and the caveat stands:
  - The catalog also holds 10,752- and 9,216-token prefill graphs, under the attention
    threshold, where every rank runs attention over all their tokens. The principled
    headroom is `max(12288 / 2, 10752)` tokens, 1.81 GiB, which saves only 192 MiB and
    does not tune.
  - The 22K and 160K benchmarks ended on such a remainder graph without an OOM. That is
    evidence the planner's figure over-reserves, not proof: serve-time transients
    outside the captured graphs are what it guards.
  - An upstream answer on what the 128 KiB/token covers under row-sharding would settle
    it. That is why the mode is opt-in and the default stays `pipelined`.
- **Production export (image `rpd4551650`):** `PREFILL=rowshard`, no overrides, gave
  `glm53-fp4-local@gb202-tp2-202611291332` (receipt `core-v16-rowshard.txt`):
  - tuning OK in 117 s, 4,791 MiB free per GPU after measurement
  - served through the switch transaction: 1,914,368 KV tokens and 74 snapshot slots,
    identical to the experiment
  - "09:40 → 13:15 in minutes" → `215`, `finish=stop`
- **Capacity:** with the headroom fixed, the tuning limit no longer moves with slots. It
  is 304 MiB (319,220,420 bytes) at CONC=5, 6 and 8 alike. What grows with slots is
  `sequence.kda_prefill.segment`'s own scratch: no candidate fits at CONC=5, 6 or 8
  (each failing at "Prepare and tune kernels", 21 s in), and CONC=4 tunes. So four slots
  is the ceiling at TP2, and `v17_prefill_capacity rowshard` defaults to `0 4`.

## Not yet qualified (as of 2026-11-30)

- The fourth pin's `baseline` and `rowshard` cores: not exported. Only the default mode
  was re-exported, for both variants. Re-export a mode before serving it: the old cores
  are gone.
- Byte-reproducible compiled artifacts (`graphs`, `kernels`, `initial-state-globals`):
  they differ between exports from the same pins (see "Cores exported and accepted").
  Only matters if core hashes are ever used as an identity.
- Relaxed ordering (`NVreg_EnablePCIERelaxedOrderingMode=1`): its effect on v17's PCIe
  collectives, and whether it passes `flare doctor` without the bypass.
- PR #55's MXFP8 attention: this checkpoint's attention is already FP8 (`F8_E4M3`,
  5.4 GiB in total), so converting it saves no memory. Its speed is unmeasured.
- Full rowshard's headroom (patch 0002) against serve-time transients beyond the
  benchmarks: a long soak at four concurrent long prompts.
- Whether the boot receipt's Plan/Allocate grep matches upstream's log lines. The
  receipt is informational, not a gate; the container log has the `Allocate cache` line.
