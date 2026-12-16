# DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw on Flare — the `deepseek` primary (2026-12-16)

## Status

**The `deepseek` primary since 2026-12-16** (`switch-primary.sh deepseek`, Pi's `/switch deepseek`;
Pi's default model). On the same day every DeepSeek-V4.1-Flash-1017 profile retired with its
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
2. **Flare 0.7.5** (`flare:release` moved to it on 2026-12-16, digest `9316fad2…`, revision
   `a8f43fb9`). Not needed — the card targets 0.7.4 — but worth an A/B once pinned.
3. **The QAD-v5 refresh** of this package (re-pin, re-download the changed files, re-measure).
