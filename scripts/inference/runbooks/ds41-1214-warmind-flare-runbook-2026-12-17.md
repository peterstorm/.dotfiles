# WARMIND-1214 TrellisMX DUO on Flare 0.7.5 (TP2) — runbook, 2026-12-17

Status: **drafted, not yet downloaded or served.** Profile `ds41-1214-flash-warmind-tp2`, served id
`deepseek-v4.1-flash-1214-warmind-tp2`, scripts in `scripts/inference/deepseek/ds41-1214-warmind/`,
contract `tests/ds41-1214-warmind-contract.sh`.

## What it is

[`jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202)
v2.0 (`0637088a`, 2026-12-17) is the same DeepSeek-V4.1-Flash-1214 TrellisMX 2.35 bpw quantization the
`deepseek` primary serves (core v3, `27ad8d12`), re-exported for Flare **0.7.5** with a steering
vector applied per request ("DUO"):

- no `core_parameters`, or `"core_parameters": {"steering_scale": 0.0}`: stock 1214, bit-exact per the
  card (its checks: 0.000000 drift between 0.0 and omitted, no prefix-cache bleed between scales);
- `"steering_scale": 1.0`: WARMIND-1214 (the card: refusals 89 → 1 of 100; SQuAD 2.0 answerable 92.0 →
  91.0 % on gb202-tp2).

So it can replace core v3 without losing stock 1214. What the card does not say: whether this
export carries core v3's fixes (C>=2 verify pack RAW, C=1 mHC wait_pdl=False WAR). Bench it against
core v3 before retiring that.

## What differs from 1214 core v3

Compared by sha256 (the Hub's LFS oids against `ds41-1214-trellismx/package.manifest`), the TP2
closure is 142 files, 359.81 GiB; **119 are byte-identical to core v3**, including all 8 Engram tables
and both shards' expert extents. The 23 that differ, 7.45 GiB: 12 of the 22
`weights/tp2/rank-*/group-*` files and 1 of the 5 `weights/shared/group-*` files (per-TP shards the
runtime builds; `weights/tp2/shared/group-000` is identical), the 6 `deployments/gb202-tp2/*` files
(each rank's graphs, kernels and initial state), the signed `model.safetensors`, `publisher.json`
(another publisher), `README.md` and `.gitattributes`.
The whole repo is 370.04 GiB; the TP1 and pool deployments are not fetched.

| | 1214 core v3 | WARMIND v2.0 |
|---|---|---|
| Flare | 0.7.4, `sha256:4a43375c…` | 0.7.5, `sha256:9316fad2…` (hyperflare-inference `a8f43fb9`, `flare:release` on 2026-12-17) |
| publisher | `local-inference-lab`, key `937c0143…` | `jcartu`, key `52bdd3a8…` (the card's fingerprint; sha256 of the key in `publisher.json`) |
| runtime env | none | `CUDA_DEVICE_MAX_CONNECTIONS=32` (the card, for SM120 multi-GPU) |
| card arguments | MTP7, adaptive verification, 64 rows, alpha 1.0, `--kv-cache-limit memory` | the same |

Checked 2026-12-17: the 0.7.5 image builds and passes the build script's label and version checks
(`peterstorm/flare-ds41-trellismx:flare-0.7.5-9316fad2cf12`), and its `flare run --help` lists every
flag the shared run script passes (22 of 22). Steering has no server flag; it is per request only.

## Seeding instead of downloading

`models/ds41/warmind-1214` is its own dataset (`machines/desktop/disks.nix`), tuned like
`trellismx-1214` for the Engram tables Flare reads at random. On desktop it starts as a **ZFS clone**
of a `trellismx-1214@warmind-seed` snapshot: the identical files share their blocks (and keep the 16K
records the Engram tables were written with), so the clone costs nothing until the downloader rewrites
the 23 files that differ. hf skips the rest because the cloned `package/.cache/huggingface` metadata
carries their etags, and an LFS etag is its sha256.

While the clone exists, `trellismx-1214` cannot be destroyed without `zfs promote
rpool/models/ds41/warmind-1214` first. A fresh install has no 1214 package to clone; the downloader
then fetches all 359.81 GiB.

## Procedure

Every step but the last is safe while `deepseek` serves.

1. `TRELLISMX_PROFILE=warmind scripts/inference/deepseek/ds41-trellismx/build-ds41-trellismx-image.sh`:
   the 0.7.5 image, checked against the pinned digest, version and revision.
2. `seed-ds41-1214-warmind.sh` (plan), then `seed-ds41-1214-warmind.sh --apply`: snapshot, clone, mount,
   and remove what belongs to 1214 alone (its marker, its trust store, its download body, `config.json`
   and `LICENSE`, which this repo does not have).
3. `download-ds41-1214-warmind.sh --wait`: fetches the 7.45 GiB, then re-hashes all 142 files and
   writes the marker.
4. `./system-apply.sh` when convenient: the dataset's mount moves from the seed's manual mount to the
   declared one.
5. `run-ds41-1214-warmind.sh --preflight`, then `PCIE_PERF_CHECK=bypass switch-ds41-1214-warmind.sh start`
   (stops `deepseek`). Return with `switch-ds41-1214-warmind.sh stop` and `switch-primary.sh deepseek`.

## Open questions

- The trust pins have not been checked offline against 0.7.5 the way 1017's were; the first launch is
  that check (a wrong namespace or key is refused before anything runs).
- Decode speed against core v3 on the paired bench, headless (Xorg on GPU 0 costs ~25 %), at both
  steering scales.
- Pi: the catalog does not offer it yet. Steering needs Pi to send `core_parameters`, which it does not.
