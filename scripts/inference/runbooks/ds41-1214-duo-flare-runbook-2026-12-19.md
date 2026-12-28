# WARMIND-1214 DUO on Flare (TP2) — runbook, 2026-12-19

Status: **the `duo` / `duo-warmind` primaries** (from 2026-12-19). The pins are **v4.0** (PAIR8K 2.60 bpw,
below) since 2026-12-25 (v4.1 checked 2026-12-28, *not taken*); every section after it describes the
TrellisMX 2.65 bpw v2.1 it replaced, except *Steering*, which holds for both. Profile `ds41-1214-flash-duo-tp2`,
served id `deepseek-v4.1-flash-1214-duo-tp2` on :8000 (stock) and `warmind-1214-duo-tp2` on :8002
(WARMIND, through `warmind-duo-proxy`). Scripts in `scripts/inference/deepseek/ds41-1214-duo/`,
contract `tests/ds41-1214-duo-contract.sh`. Plan and history:
`docs/plans/2026-12-18-warmind-duo-switching.md`.

## v4.0 (2026-12-25): PAIR8K 2.60 bpw, replacing 2.65

[`jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.0-TP2-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.0-TP2-FLARE-gb202)
@ `5589ba8d`: Festr's PAIR8K 2.60 bpw weights (full 543.6B QAD v2.2) with jcartu's smaller MTP-7 draft
bank, 4-way vision and the same per-request steering. It took over the `duo` names (container, served
ids, `:8002` proxy, Pi and ARTEX entries), which never named a bit width, so no client changed.

| | 2.65 v2.1 (retired) | v4.0 |
|---|---|---|
| Flare | 0.7.7 | **0.7.9** (the card's minimum; LIL's image + the upstream binary, as before) |
| slots | 4 of 4 | **8 of 16** |
| KV tokens | 2.45M (measured, C=4) | **5,155,328** (measured, 8 slots; card: 4.49M at C=16) |
| vision | not offered | offered in Pi's catalog on both models |
| package | 156 files, 376.75 GiB | 100 files, 374.87 GiB, one deployment (`gb202-tp2-dcp2`) |

- **8 slots**, not the card's 16: eight conversations at Pi's 400K cap need 3.2M KV tokens and fit;
  sixteen need 6.4M and do not. ARTEX goes from 1 task at once to 2.
- **0.7.9 has no adaptive-verification flags.** `--mtp-adaptive-verification`, which 0.7.7 took, is gone
  from `flare run --help`; the pins pass only `--mtp-draft-tokens 7 --kv-cache-limit memory`.
- The card starts the server with `--core-parameter steering_scale=1.0`. **We do not**: :8000 is stock.

### Package and storage

`/models/ds41/warmind-1214-duo-v4` (`rpool/models/ds41/warmind-1214-duo-v4`, 16K records). The eight Engram
files (188.83 GiB) are byte-identical to the 2.35 and 2.65 packages' under other names
(`deployments/gb202-tp2-dcp2/engram-T-shard-S-*` = `weights/shard-0S/engram-T-*`), so they were
block-cloned and only the other 186 GiB downloaded. `cp --reflink=always` fails between two datasets
("Invalid cross-device link"); plain `cp` clones (`copy_file_range`), shown by the pool's `bclonesaved`
going from 202G to 390G. The clones are in 16K blocks (`zdb`), which decode needs (below).

    scripts/inference/deepseek/ds41-1214-duo/download-ds41-1214-duo.sh --wait     # download, then hash all 100 files
    TRELLISMX_PROFILE=duo scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh
    scripts/inference/deepseek/ds41-1214-duo/run-ds41-1214-duo.sh --preflight

### Cutover and retiring 2.65

v4.0 reuses the container name, so a failed v4.0 launch cannot restart the 2.65 container: until 2.65 is
deleted, the way back is `switch-ds41-1214-duo.sh start` from a checkout with the 2.65 pins. In order:

1. `PCIE_PERF_CHECK=bypass switch-ds41-1214-duo.sh start` from the v4.0 checkout (`switch-primary.sh duo` is
   a no-op while the 2.65 container serves, since it knows a primary by its container);
2. check it (*Verify*), merge, `./system-apply.sh` on desktop: disks.nix drops both 2.65 datasets and
   declares v4.0's. **Apply before destroying**: a declared dataset that is gone drops desktop to the
   emergency shell at boot (PR #81);
3. `zfs destroy` `warmind-1214-duo` (the clone), then `trellismx-1214-265` with its snapshot (the origin).

### Not taken: jcartu's 2.35 bpw DUO (checked 2026-12-25)

[`jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202)
@ `0637088a` (Flare 0.7.5) would give `deepseek` a WARMIND side, but on the weights before Local
Inference Lab's QAD release: of the files QAD changed, 17 (6.55 GiB) are byte-identical to core v3's
and none to core v4's, which `deepseek` serves (KLD 0.133 against 0.1006, LIL's card). So it must not
replace `deepseek`, and beside it would be a third container for a WARMIND that `duo-warmind` already
serves from newer weights (operator's choice: skipped). Look again if jcartu re-exports it on core v4.

### Not taken: v4.1, the "Speed Drop" (checked 2026-12-28)

[`jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.1-TP2-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.1-TP2-FLARE-gb202)
@ `1a0a1b55` (Flare 0.7.10+): the same PAIR8K 2.60 bpw QAD v2.2 weights and steering as v4.0 with re-tuned
kernels, but its one deployment is `gb202-tp2`. Without DCP each card keeps its own copy of the KV cache.
Compared from the card and the file lists; v4.1 was not run here.

| card, C=16 capture | v4.0 (`gb202-tp2-dcp2`) | v4.1 (`gb202-tp2`) | |
|---|---|---|---|
| 128K cold prefill (TTFT) | 34,371 tok/s (3.81 s) | 36,802 tok/s (3.56 s) | +7% |
| decode, C=1 at 64K | 275.9 tok/s | 290.5 tok/s | +5% |
| decode, C=8 at 64K | 925 tok/s | 990 tok/s | +7% |
| decode, C=16 at 0K | 1,376.5 tok/s | 1,509.9 tok/s | +10% |
| KV tokens | 4.49M | 1.81M | **-60%** |

- **The KV pool decides it.** 1.81M holds four conversations at Pi's 400K cap; eight, our slot count, need
  3.2M. Serving 8 slots instead of 16 frees some (v4.0: 4.49M to 5.16M), not enough to close that.
- **Prefix snapshots live in the same pool.** In v4.0's first session (2026-12-25/26, 165 requests, one at a
  time, 39K prompt tokens on average) requests held at most 0.14M tokens and checkpoints 0.36M, but
  snapshots grew to 1.97M (Prometheus, `flare_snapshot_backing_pages` x `flare_kv_page_tokens`). That load
  would run on v4.1, evicting snapshots sooner.
- **The gain is small against v4.0.** The announced +15.7% prefill is against stock PAIR8K; against v4.0 it is
  0.25 s on a cold 128K prompt. The decode gain appears to come from dropping DCP, not from the new kernels:
  the card's untuned `gb202-tp2` build decodes about as fast (281.5 at C=1/64K, 1,513.9 at C=16).
- **It may be smaller here.** The card's run kept the 188.8 GiB Engram tables in RAM; desktop has 91 GiB and
  reads them from disk through a row cache.

The TP4 package announced with it (`jcartu/WARMIND-1214-DUO-v4.1-TP4-FLARE-gb202`) needs four cards.

**Look again** if jcartu ships these kernels with DCP=2, or if speed comes to matter more than long or
parallel sessions. What taking v4.1 as published would involve:

- **Download:** 13.2 GiB of 376 (16 files, mostly the two `weights/tp2/rank-*/misc.safetensors`); the other
  362.8 GiB are byte-identical to v4.0's and can be block-cloned.
- **Pins:** `TRELLISMX_DEPLOYMENT=gb202-tp2`, core sha256 `9421415223de560d7fb676409867d2230a0fe20a8d5fc446813c3d285560b57a`,
  a new manifest, and the slot count from the KV measured at boot. The publisher key is unchanged.
- **Runtime:** Flare 0.7.10+, overridden in this package's `pins.sh` so Nano and Glimmer stay on 0.7.9. The
  v0.7.10 `flare-linux-amd64.tgz` is sha256 `b99f63ca693f8661dc735ec76a7c11305f94a763f72a97af4ebd8a1121d94c2e`.
- **Arguments:** the card runs `--deployment gb202-tp2 --max-concurrency 16 --mtp-draft-tokens 7
  --prefix-cache-memory 14G --core-parameter steering_scale=1.0 --embedding-table-storage ram` with
  `CUDA_DEVICE_MAX_CONNECTIONS=32`. Here: `--embedding-table-storage disk --embedding-table-cache-size 32GiB`
  (the card's form for 96-192 GiB hosts), and no `--core-parameter`, since :8000 is stock.

### Verify (2026-12-25, all passed)

- **Boot:** 43 s from the switch to promoted; 92.16 GiB loaded a GPU, 5,155,328 KV tokens, 610 shared
  snapshot slots. All 100 files hashed first (`--wait`).
- **Steering**, on the first token's top-5 logprobs, one request at a time, three prompts: :8000 with no
  parameter = `steering_scale: 0.0`, :8002 = :8000 at 1.0, and :8002 with an explicit 0.0 = stock, each with
  a difference of 0.0000; 1.0 differs from stock on all three. Compare logprobs sequentially, not whole
  answers in parallel: at temperature 0 batching alone changes the text (2.65 failed that comparison too).
- **Vision:** a two-colour test image was read correctly on both ports.
- **Speed**, same probe on both builds (1,200-token essays, half of them on :8002, prefill included):

| aggregate tok/s | C=1 | C=4 | C=8 |
|---|---|---|---|
| 2.65 v2.1 (4 slots) | 196 | 361 | 370 |
| v4.0 (8 slots) | 207 | 452 | **667** |

Not measured: a task bench against `deepseek`, and decode at long context.

### Applied without the pending nixpkgs bump

`main` also carries NixOS 27.05 (flake.lock 4921d142: kernel 6.18.68, NVIDIA 595 -> 620). A plain `switch` to
that leaves new NVIDIA userspace on the old kernel module until a reboot, so this change was applied from
`main` with desktop's previous flake.lock. Take the bump with `./system-apply.sh --boot` and a reboot.

## What it is (2.65 v2.1)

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

`machines/desktop/warmind-duo-proxy.nix` runs `shared/warmind_duo_proxy.py` on 0.0.0.0:8002
(since 2026-12-26 for the Nano and Glimmer DUOs too). On every request it asks :8000 what it serves.
For `deepseek-v4.1-flash-1214-duo-tp2` it lists the id `warmind-1214-duo-tp2` and adds
`core_parameters.steering_scale = 1.0` unless the caller set one; while :8000 serves no DUO core it
answers 503. A POST to a path it cannot steer is a 404, never a stock answer. Pi: provider `desktop-vllm` (stock) and `desktop-warmind` (WARMIND);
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
