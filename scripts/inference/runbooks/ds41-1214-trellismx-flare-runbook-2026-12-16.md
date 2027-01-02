# DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw on Flare — the `deepseek` primary (2026-12-16)

## Status

**Current (since 2026-12-31):** see [*BVT v4.1 HYB-E4M3 2.54 bpw Megakernel on Flare 0.8.0*](#bvt-v41-hyb-e4m3-254-bpw-megakernel-on-flare-080-2026-12-31)
below (`deepseek` primary; `duo` replaced `deepseek` as Pi's default model on 2026-12-29). The
sections between here and *BVT v4.1* record the retired 2.35 bpw TrellisMX history.

**The `deepseek` primary since 2026-12-16** (`switch-primary.sh deepseek`, Pi's `/switch deepseek`). On the same day every DeepSeek-V4.1-Flash-1017 profile retired with its
weights (`warmind`, the 1017 native `deepseek`, and `trellis`, this package's 1017 predecessor): see
INDEX.md, *Retired 2026-12-16*. `deepseek-1214` (the same model, exact MXFP4 on ds4-native) stays a
primary beside it.

The 1017 profile's runbook (`ds41-trellismx-flare-runbook-2026-12-13.md`) holds the method: the
runtime, trust path, launch, workstation gates and the paired task bench. This file records only what
differs for 1214 and what was measured.

## What it is

Local Inference Lab's `DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE@27ad8d12` (core v3, served since
2026-12-16; core v2 `078e3862` before it, see *Core v3*), the gb202 core's
TP2 deployment (`gb202-tp2`, all weights resident), served by their unmodified Flare 0.7.4 runtime —
the card: *"100% compatible with unmodified `ghcr.io/local-inference-lab/flare:release` (`v0.7.4`)"*.
Same runtime image, signing key, publisher and card serving arguments as 1017: the 1214 pins
(`deepseek/ds41-1214-trellismx/pins.sh`) source 1017's and override only the package, its names
(`ds41-1214-flash-trellismx-tp2`, `deepseek-v4.1-flash-1214-trellismx-tp2`) and its root.

This revision is the publisher's **calibrated pre-QAD** release (5-pass Cholesky-GPTQ; KLD 0.126 /
0.133 at 2K / 8K against native 1214 MXFP4, per the card). A QAD-v5 refresh "will update gb202 in
place": re-pin the revision and regenerate `package.manifest`; the downloader fetches only changed files.

## Scripts: one profile, two packages

No second run/switch pair. The 1017 scripts take their pins through
`deepseek/ds41-trellismx/select-pins.sh`, where `TRELLISMX_PROFILE` picks `1017` (default) or `1214`
from a fixed list (never a path) and is exported, so the run script a switch launches serves the
same package. The 1214 entry points are wrappers:

    deepseek/ds41-1214-trellismx/run-ds41-1214-trellismx.sh  --preflight | --identity | [--launch]
    PCIE_PERF_CHECK=bypass deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh {status|start|stop}

`switch-primary.sh deepseek` runs the switch with every knob cleared (`TRELLISMX_PROFILE` included)
and the PCIe check bypassed, as `trellis` did. `tests/ds41-1214-trellismx-contract.sh` pins the
package against its manifest, the inheritance from 1017, the distinct names and the wrappers.

## Storage: its own dataset, Engram tables in 16K records

The package was first downloaded (2026-12-15) onto `rpool/models/ds41` (1M records, metadata-only
ARC). Flare reads the Engram tables from disk at random while decoding, ~48 rows a token, and on that
dataset every row cost a whole 1 MiB read: during decode the pool ran **6.4K reads/s at 6.1 GB/s**,
which caps C=1 decode near 6,400 / 48 ≈ 133–150 tok/s. It measured 146 (the card: 251–270 on the
same core). It is the failure `machines/desktop/disks.nix` already records for the ds4-native Engram
copy (`models/ds41/engram`).

The package now lives in its own dataset, `rpool/models/ds41/trellismx-1214` (disks.nix), at
`/models/ds41/trellismx-1214`: data cached in ARC, and block size per file — ZFS fixes it when a file
is written — so the weights Flare loads once at start were written at 1M (they still load in ~23 s)
and the eight `engram-*.safetensors` at 16K. The move went file by file with `dd` (never `cp`: block
clone keeps the source's 1M blocks), each file checked against its pinned sha256 (the rest with
`cmp`) before its source was deleted; 48.6 GiB of abandoned `hf` `.incomplete` partials were dropped.
`zdb -O` confirms `dblk=16K` for the Engram tables and `1M` for the weights.

## Measured on desktop (2026-12-16)

`probe-hyperflare-throughput.py`, the 1017 runbook's parameters (temperature 1, top-p 1, reasoning
low, 3 repetitions; 750 sentences ≈ 22K prompt, 2,800 ≈ 80K), disk Engram, 32G row cache, 16G prefix
cache, 8 slots, PCIe check bypassed, 400 W. Receipts in `/models/nvme2/bench/ds41-1214-trellismx/`.

| aggregate decode, tok/s | C=1 | C=4 | C=8 | prefill 22K / 80K |
|---|---|---|---|---|
| graphical session, old 1M dataset (`graphical/`) | 113 | 180 | 233 | 21.6k / 22.8k |
| headless, old 1M dataset | 146 | 224 | 282 | 21.3k / 22.3k |
| **headless, own dataset** (`zfs-16k/`) | **222** | **413** | **541** | **21.0k / 22.0k** |
| **core v3**, headless, own dataset (`core-v3/`) | **229** | **402** | **542** | **21.3k / 22.3k** |
| 1017 package, same day, headless (control, `control-1017-2026-12-16/`) | 241 | — | 560 | |
| 1017 package, 2026-12-13 (its runbook) | 262 | 429 | 563 | 21.4k / 22.3k |

- **Two causes, both removed.** The graphical session (Xorg on GPU 0) costs ~25 % of decode:
  Flare's TP2 decode runs both GPUs in lock-step through thousands of tiny steps, which the display
  interrupts; prefill's large batches hide it. The dataset cost the rest. Measure headless.
- **What remains is the model.** 1214 sits 3–8 % under 1017 with its MTP acceptance length 2.54
  against 2.71 (the pre-QAD core drafts less well); the card's 251–270 is at 600 W.
- **KV: 6,414,720 tokens** (50,115 pages a GPU), against 1017's 6,975,872 at the same 8 slots.
- **Boot: 26–27 s** to serving; the switch's full acceptance passes (healthy, authenticated, exact
  id, decodes, `:8011` bridge).

**Paired task bench, 1214 TrellisMX arm only** (`benchmarks/paired-task-bench`, 8 tasks × 3 reps,
temperature 1, top-p 1; `runs.jsonl` in the receipts folder): **24/24 passed, mean 43.1 s and 12,595
completion tokens a task, 1 broken tool call, every episode finished** — no Flare HTTP 500 (1017
lost 5 of 48 episodes' last turn to it). The native arm (`deepseek-1214`) was not run, so this is
not yet a paired comparison; on the same tasks and settings the 1017 package measured 23/24, 48.1 s,
12,025 tokens and 9 broken calls (2026-12-13, unpaired with today's run). A first arm on the old
1M dataset is kept as `pilot-zfs-1M/` (15 episodes, not comparable: decode was capped).

## As a primary

Made the `deepseek` primary by the owner on 2026-12-16 ("retire 1017 and make 1214 primary deepseek
deploy for now"). Pi's catalog entry is 1017 `trellis`'s, renamed: text only, max thinking,
`contextWindow` 400000 of the engine's 1,048,576 (the cap the owner chose for TrellisMX on
2026-12-13); ARTEX gets Flare's shape (8 slots: 3 workers a task, 2 tasks at once).

## Verified against the publisher (2026-12-16)

- **On disk = manifest:** `download-ds41-1214-trellismx.sh --verify` re-hashed all 144 files after the
  move to the new dataset: `PACKAGE OK`.
- **Manifest = Hub:** our pinned revision `078e3862` (core v2) **no longer exists on the Hub**: at
  04:00 UTC the publisher squashed `gb202` to one commit, `27ad8d12`, *"core v3 … fixes C>=2 verify
  pack RAW + C=1 mHC wait_pdl=False WAR + FI #540/#548"*. LFS objects are content-addressed, so the
  manifest was compared with v3's listing: the 132 weight files (359.25 GiB) are byte-identical by
  sha256 and size, and so are 4 of the 5 small git files (by git blob id); the 8 that differ are
  exactly the core's: `model.safetensors` (the signed core), each rank's `graphs`, `kernels` and
  `initial-state`, and the README, 0.59 GiB in all. We serve core v2 as published; v3 is the same
  weights with a rebuilt core.

## Core v3 (2026-12-16)

Re-pinned to `27ad8d12`. `package.manifest` was regenerated from the Hub listing at that revision
(LFS sha256 from the API; each small git file fetched, its git blob id checked, then hashed): the
same 144 paths, 8 lines changed. The downloader fetched only the changed files (0.59 GiB) and
`--verify` re-hashed all 144: `PACKAGE OK`. The new core files landed in 16K blocks (the dataset's
recordsize; they are read once at start, ≤ 286 MB each).

Against v2, same conditions: decode C=1 / C=4 / C=8 229 / 402 / 542 tok/s (v2: 222 / 413 / 541),
prefill 21.3k / 22.3k (v2: 21.0k / 22.0k), MTP acceptance 2.50 / 2.15 / 2.37 — within noise; **KV
6,599,808 tokens** (v2: 6,414,720, +2.9 %), boot 25.7 s. The publisher's fixes are correctness and
race fixes, not speed. The switch's full acceptance and the known-answer and tool-call checks pass.

## Open

1. **The native arm** of the paired bench, to pair today's 24 episodes against `deepseek-1214`
   (about 1.5 h): `bun src/cli.ts run --arm native-1214 --model deepseek-v4.1-flash-1214-native
   --temperature 1 --top-p 1 --reps 3 --results /models/nvme2/bench/ds41-1214-trellismx/runs.jsonl`,
   then `report --a native-1214 --b trellismx-1214`.
2. ~~**Flare 0.7.5**~~ — done 2026-12-17: core v4 targets it, so the profile now runs it (see *Core v4*).
3. ~~**The QAD-v5 refresh**~~ — done 2026-12-17 as core v4 (see *Core v4*); the throughput probe and
   paired bench are still to re-measure on it.

## Core v4: QAD release on Flare 0.7.5 (2026-12-17)

Re-pinned to `41a528b8` (*"Release v4 (201M-token v5 QAD + #481/#1166 SharedPhysicalPool + Arch B
DCP=2): gb202-tp1+tp2-202612170733"*). The publisher squashed `gb202` again; v3 `27ad8d12` is gone
from the Hub. Card KLD against native 1214 MXFP4: 0.1006 (2K) / 0.0995 (8K), against v3's 0.126 /
0.133.

- **Package delta.** `package.manifest` regenerated from the Hub listing (paginated: the tree API
  returns ~50 entries a page) as before. Against v3's closure, 94 files (340.89 GiB: every expert
  extent and Engram table) are byte-identical, 41 LFS files changed (17.39 GiB: shared, per-TP and shard
  groups 000–005 plus the core), and `weights/tp2/rank-{0,1}/group-009/010` (2.11 GiB) were dropped
  (left on disk, outside the manifest). Now 140 files (those 135 LFS files plus the 5 small git
  files), 358.28 GiB. `publisher.json` unchanged, so the
  trust pins hold. The downloader fetched only the delta; `--verify`: `PACKAGE OK` (3m51s).
- **Runtime.** Core v4 targets Flare 0.7.5, so the 1214 pins now override 1017's 0.7.4 with stock
  `flare:0.7.5` (`sha256:9316fad2…`, = `release`), the image warmind already pins and built, plus the
  card's `CUDA_DEVICE_MAX_CONNECTIONS=32`. The contract tests changed to match (1214 no longer inherits
  1017's runtime; warmind may share 1214's 0.7.5 tag).
- **Not taken: `gb202-tp2-dcp2`.** Arch B DCP=2 (22.28M KV, card: ~0% at C=16, 1–4% slower at C=1..8)
  needs the publisher's `flare:0.7.5-lil-dcp` (`sha256:ee485738…`: stock 0.7.5's 6 layers plus 2, fork
  revision `8fee68f4`, built 2026-12-17), and Pi's 400K × 8 slots use well under the 10.30M KV non-DCP
  already gives. Worth it only for 16 slots at long context; to try it, add the dcp2 deployment to the
  closure and A/B it here. The deployment's files are not in the closure.
- **Rollback.** `rpool/models/ds41/trellismx-1214@core-v3-27ad8d12-pre-v4` holds v3 on disk; roll
  back with `git revert` of the re-pin plus `zfs rollback` of that snapshot, then restart.
- **Boot (desktop).** Healthy, authenticated, exact id, decodes, `:8011` bridge; **10,300,672 KV
  tokens** (80,474 pages a GPU; v3: 6,599,808, so +56 %). The card's stock-0.7.5 figure is 10.35M. A single unbenched C=1 request decoded at 217 tok/s.
  The paired task bench and the throughput probe have not been re-run on v4.

## BVT v4.1 HYB-E4M3 2.54 bpw Megakernel on Flare 0.8.0 (2026-12-31)

Replaced the retired 2.35 bpw TrellisMX core v4 behind the same `deepseek` primary names
(`ds41-1214-flash-trellismx-tp2`, `deepseek-v4.1-flash-1214-trellismx-tp2`, dataset
`/models/ds41/trellismx-1214`), as `duo` v4.0 replaced 2.65 v2.1:

- **Package.** [`local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE`](https://huggingface.co/local-inference-lab/DeepSeek-V4.1-Flash-1214-BVT4.1-HYB-E4M3-2.54bpw-QAD-FLARE)
  @ `75f397ea` (`gb202-tp2-202612311813`: single-launch spill-free `Bvt33DecodeLayerKernel`
  megakernel, Symmetric-KL `0.55/0.45` QAD v2.2 + EidoCal-PTQ v1.2.1-clean). One deployment
  (`gb202-tp2-dcp2`, 100 % VRAM-resident, DCP=2 KV, vision `image_concurrency=4`, `MTP-7`).
  Closure: **104 files, 372.26 GiB** (drops 3 card SVGs under `assets/`). Same Local Inference Lab
  signing key (`937c0143…`, `publisher.json` byte-identical to 1017/2.35).
  - Card fidelity vs native 1214 teacher: `2K` KLD `0.0948` (rev `0.0985`), `8K` KLD `0.0875`
    (`90.49%` T1, rev `0.0924`), live `OOD-15` `0.02711` (`93.33%` T1), 8/8 polyglot coding
    languages improved over 2.60 bpw (`-14.3%` fwd / `-18.8%` rev).
  - Card speed (`2× RTX PRO 6000`, 600W, RAM Engram, `C=32`): `8.55M` pure-VRAM KV (`1,012`
    snaps), `1.7 s` graph upload, `487–497 AVG / 705 MAX tok/s` coding, `317 → 2,129 tok/s`
    decode @ 32K (`C=1..32`), `31.9K tok/s` 128K prefill.
- **Storage & Engram block-clone.** The 8 Engram files (`188.83 GiB`,
  `deployments/gb202-tp2-dcp2/engram-{0,1}-shard-{0,1}-{weights,scales}.safetensors`) are
  byte-for-byte identical to `warmind-1214-duo-v4`'s (and retired 2.35's), so they were ZFS
  block-cloned (`cp`) inside `rpool` directly into
  `/models/ds41/trellismx-1214/package/deployments/gb202-tp2-dcp2/` (preserving 16K blocks with 0
  extra pool allocation), and only the remaining 96 closure files (`183.42 GiB`) downloaded.
- **Runtime.** Flare `v0.8.0` (`73a95ac8`) built via `Dockerfile.flare-binary` over LIL's pinned
  base image (`sha256:9316fad2…`), verified by tarball SHA-256 (`58faeb0d…`) and `flare --version`:

      TRELLISMX_PROFILE=1214 scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh

- **Serving & ARTEX.** Captured for `32` slots; serves **`16` slots** by default (`16 × 400K =
  6.40M <= 8.55M` KV, giving ARTEX 4 tasks × 3 workers instead of 2). Pi's catalog entry adds
  `"image"` input (vision) alongside `"text"`. Like Flare `0.7.9`, `0.8.0` takes `--mtp-draft-tokens 7
  --kv-cache-limit memory` with no adaptive-verification CLI flags.
- **Desktop boot & verification (2026-12-31, 400W TDP, disk Engram, 32G row cache, 16G prefix cache):**
  - `download-ds41-1214-trellismx.sh --verify` re-hashed all 104 files (`372.26 GiB`): `PACKAGE OK`.
  - **Boot + acceptance:** **26 s** wall time (`183.3 GiB` weights loaded in `20.5 s`, `208` CUDA
    graphs uploaded in **`0.8 s`**); `90.76 GiB/GPU` loaded; **`8,635,136` pure-VRAM KV tokens**
    (`7.3 GiB`, `33,731` KV pages/GPU, `1,022` shared snapshot slots); healthy, authenticated,
    exact id (`deepseek-v4.1-flash-1214-trellismx-tp2`), `:8011` Prometheus bridge verified,
    promoted to `restart=unless-stopped`.
  - **Smoke checks (C=1, temperature 0, reasoning `low`):** cold Python coding (300 tok) decoded at
    **`320.2 tok/s`** (`0.94 s`), warm Rust coding (512 tok) at **`435.7 tok/s`** (`1.18 s`);
    two-color (red/blue) 64×64 PNG vision check read both halves accurately.

### 2027-01-02 core refresh: `gb202-tp1+tp2-202701020447` (`7101e159`)

Re-pinned to `7101e1599a3fcf79fecd4937279029969d0b24b8` (`gb202-tp1+tp2-202701020447`), Local
Inference Lab's kernel stability refresh (`flashinfer#1006` coherent scratch loads, `#1014`
NaN-safe H24 MLA epilogue, `hyperflare-blackwell-recipes#959`; fixes intermittent `prepared model
reported device error` bursts under concurrency):

- **Package & layout.** Same model, quantisation (`2.54 bpw` BVT v4.1 `HYB-E4M3` SymKL QAD v2.2),
  Flare `0.8.0` runtime (`73a95ac8`), and Local Inference Lab signing key (`937c0143…`). The
  publisher unified the package into `weights/{shared,shard-00,shard-01,tp2}` plus three deployments
  (`gb202-tp1-pool`, `gb202-tp2`, `gb202-tp2-pool`). We serve **`gb202-tp2`** (100 % VRAM-resident,
  DCP=2 KV, vision `image_concurrency=4`, `MTP-7`). Closure: **139 files, 368.99 GiB**
  (`396,201,550,740` bytes; drops TP1/pool metadata and card SVGs). The 8 Engram files (`188.83 GiB`)
  are byte-identical to `75f397ea` and were hard-linked from `deployments/gb202-tp2-dcp2/` into
  `weights/shard-0{0,1}/`.
- **Verification (`download-ds41-1214-trellismx.sh --verify`):** all 139 files (`396,201,550,740`
  bytes) match `package.manifest`: `PACKAGE OK`.
- **Desktop cutover & boot (2027-01-02, 400W TDP, disk Engram, 32G row cache, 16G prefix cache,
  16 of 32 slots):**
  - **Boot + acceptance:** **`23.8 s`** Flare startup (`183.4 GiB` weights loaded in `20.6 s`,
    `10,826` kernels prepared in `0.4 s`, `208` CUDA graphs uploaded in `0.8 s`); `34 s` switch
    wall time to promoted `restart=unless-stopped`; healthy, authenticated, exact id, `:8011`
    bridge verified.
  - **KV & DCP=2:** **`8,635,136` pure-VRAM KV tokens** (`7.3 GiB` total = `3.63 GiB` / `33,731`
    KV pages per GPU × `256` `flare_kv_page_tokens` = DCP=2 pooled KV, `1,022` shared snapshot
    slots, `90.76 GiB/GPU` loaded; matches `75f397ea` at C=16; card quotes `8.48M` at C=32).
  - **Coherence, vision & concurrency burst (temperature 0, reasoning `low`, `max_tokens=1536`):**
    - Vision (64×64 red/blue PNG): accurate (`"The left half is red and the right half is blue."`,
      `0.37 s`).
    - C=1 coding: Python Tarjan SCC (`1,008 tok`) at **`369.8 tok/s`** (`2.73 s`), Rust ring buffer
      (`1,536 tok`) at **`350.0 tok/s`** (`4.39 s`).
    - Concurrent arithmetic + Python function sweep (`105` total requests admitted/completed across
      a `256`-tok warmup sweep and the full `1,536`-tok sweep):
      - `C=1`: `1/1` coherent, `345.7 tok/s`
      - `C=2`: `2/2` coherent, `451.2 tok/s`
      - `C=4`: `4/4` coherent, `703.0 tok/s`
      - `C=6`: `6/6` coherent, `938.0 tok/s`
      - `C=16`: `16/16` coherent, **`1,415.1 tok/s`**
      - `C=20` (16 active + 4 queued): `20/20` coherent, **`1,385.5 tok/s`**
    - **Errors:** `0` failed requests, `0` error finishes, `0` warnings/errors (`prepared model
      reported device error` absent) in Flare logs.
- **Follow-up (separate changes after soak):**
  - Consider retiring `pi/extensions/device-recovery.ts` after a quiet day or two with zero device
    errors.
  - Reclaim space by removing the old `deployments/gb202-tp2-dcp2/` and stale `75f397ea` layout
    files under `/models/ds41/trellismx-1214/package/` once rollback is no longer needed.
