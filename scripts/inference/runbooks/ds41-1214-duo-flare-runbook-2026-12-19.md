# WARMIND-1214 TrellisMX 2.65 bpw DUO on Flare 0.7.7 (TP2) — runbook, 2026-12-19

Status: **the `duo` / `duo-warmind` primaries** (from 2026-12-19). Profile `ds41-1214-flash-duo-tp2`,
served id `deepseek-v4.1-flash-1214-duo-tp2` on :8000 (stock) and `warmind-1214-duo-tp2` on :8002
(WARMIND, through `warmind-duo-proxy`). Scripts in `scripts/inference/deepseek/ds41-1214-duo/`,
contract `tests/ds41-1214-duo-contract.sh`. Plan and history:
`docs/plans/2026-12-18-warmind-duo-switching.md`.

## What it is

[`jcartu/WARMIND-1214-TrellisMX-2.65bpw-DUO-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-1214-TrellisMX-2.65bpw-DUO-FLARE-gb202)
v2.1 (`d752d4d1`, 2026-12-19): Festr's DeepSeek-V4.1-Flash-1214 TrellisMX 2.65 bpw v7 QAD weights
(Local Inference Lab's `DeepSeek-V4.1-Flash-1214-TrellisMX-2.65bpw-FLARE`) with WARMIND's steering in
one signed core. Per request: no `core_parameters.steering_scale`, or 0.0, is stock 2.65 v7; 1.0 is
WARMIND-1214. Four deployments over shared LCM=2 weights; this profile downloads the three TP2 ones
and serves **`gb202-tp2-dcp2`**: 100 % of the weights resident in 2x 96 GB, DCP=2 KV pooling (card:
2.59M KV headless, against `gb202-tp2`'s 1.50M), captured for **C=4** (v2.1; the card announces v2.2
on the same weight files to restore C=16).

### The weights are 2.65 v7's (checked 2026-12-19)

`~/.local/state/ds41/warmind-1214-duo/weights-vs-2.65.txt`. The weight shards (361 GiB) are
byte-identical to Local Inference Lab's 2.65 package. Every changed `weights/tp2` file keeps its byte
count, total set bits and 4-bit value histogram exactly (re-tiled for the resident kernels, not new
values). The only new content is 1,351,800 bytes inserted at offset 10,240 of
`weights/shared/group-003` (the steering data); every one of 2.65's bytes around it is unchanged.
Not proven by this: that Flare applies the insert only at scale > 0 (the card claims 0.000000 drift
at 0.0; see *Open*).

## Runtime: Flare 0.7.7

The card requires Flare 0.7.7+ (`--core-parameter`, #1244). Local Inference Lab has no 0.7.7 image
(their `release` is still 0.7.5, `sha256:9316fad2…`), and NVIDIA/hyperflare-inference ships 0.7.7 as
binaries only. `ds41-trellismx/Dockerfile.flare-binary` takes LIL's 0.7.5 image (Debian + one `flare`
binary that links only libc) and replaces the binary with the v0.7.7 release's, refusing a tarball
whose sha256 is not `7c7c167f…` (the release asset's published digest) and a binary that does not
report `flare 0.7.7`. Labels name the base digest, version 0.7.7 and revision `7af47681`.

    TRELLISMX_PROFILE=duo scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh

## Serving

The card's resident command, with this desktop's choices (`run-ds41-1214-duo.sh --preflight` prints it):

- `--deployment gb202-tp2-dcp2 --max-concurrency 4`, MTP 7 with adaptive verification inside **32**
  rows (the TrellisMX 2.35 profiles use 64), `--kv-cache-limit memory`, `CUDA_DEVICE_MAX_CONNECTIONS=32`;
- disk Engram tables with a 32G row cache and a 16G prefix cache (the card's command), balanced
  scheduler, PCIe check bypassed (relaxed ordering off on desktop);
- **no `--core-parameter`**: :8000 stays stock. WARMIND is per request, from :8002.

GPU 0 drives the display (Xorg): the card notes Flare then trims resident KV, and recommends
`gb202-tp2-dcp2` over `gb202-tp2` for that case.

## Steering: :8000 and :8002

`machines/desktop/warmind-duo-proxy.nix` runs `deepseek/ds41-1214-duo/warmind_duo_proxy.py` on
0.0.0.0:8002: it adds `core_parameters.steering_scale = 1.0` unless the caller set one, lists the id
`warmind-1214-duo-tp2`, and answers 503 unless :8000 serves `deepseek-v4.1-flash-1214-duo-tp2`
(checked on every request). Pi: provider `desktop-vllm` (stock) and `desktop-warmind` (WARMIND);
`/switch duo` ↔ `/switch duo-warmind` (or toggle from a DUO session) reloads nothing. ARTEX: its
`desktop-primary` profile follows the last `/switch`, base URL :8000 or :8002.

## Package and storage

`/models/ds41/warmind-1214-duo` (`rpool/models/ds41/warmind-1214-duo`, 16K records): a ZFS clone of
`trellismx-1214-265@duo-seed-2026-12-19`, the verified 2.65 package. The 110 files identical by
sha256 at the same path were kept, the 37 others removed, the 46 that differ (13.42 GiB) downloaded,
and all 156 hashed against jcartu's published sha256 (`package.manifest`, digest `c25c11da…`). To
retire the 2.65 dataset, `zfs promote rpool/models/ds41/warmind-1214-duo` first.

**Engram block size, checked 2026-12-19** (`zdb -dddd` per file): all eight `engram-*.safetensors`
(188.8 GiB) are in **16K** blocks. They descend by block clone from trellismx-1214's dd-written 16K
tables (2.35 → 2.65 by reflink → this dataset by `zfs clone`), and a clone keeps its source's blocks.
That is what decode needs: Flare reads ~1 KB rows at random, and 1M blocks capped the 1214 package
at ~148 tok/s on 2026-12-16 (ds41-1214-trellismx runbook). The expert extents are 16K too (2.35 had
them at 1M); they only matter at load, since gb202-tp2-dcp2 keeps every weight resident. Re-check
after any re-download: a file the downloader writes takes the dataset's 16K, a `cp` keeps its source's.

## Operating

    scripts/inference/switch-primary.sh duo          # from another primary: the full transaction
    scripts/inference/switch-primary.sh duo-warmind  # while DUO serves: a no-op on desktop
    scripts/inference/deepseek/ds41-1214-duo/run-ds41-1214-duo.sh --preflight

## Open

- First boot: KV capacity with Xorg on GPU 0, decode at C=1/4, and whether `gb202-tp2-dcp2` runs on
  upstream 0.7.7 (fallback: `gb202-tp2`).
- Steering check at temperature 0: :8000 with no parameter ≡ :8000 with `steering_scale: 0.0`;
  :8002 ≡ :8000 with 1.0; a stock-refused probe answers differently on the two ports.
- v2.2 (C=16): a re-pin of the core and deployments only.
