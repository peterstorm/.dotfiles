# DeepSeek-V4.1-Flash TrellisMX 2.25 bpw on Flare (gb202, TP2) — 2026-12-04 (test profile)

## Status

**Prepared on the laptop on 2026-12-04, while desktop was unreachable. Not yet run on GPUs.**

Everything that does not need desktop is done and checked:
- The pins, the manifest, the image and the scripts.
- The trust path.
- A rehearsal of the exact launch, which ran up to GPU initialisation.

What is left needs desktop: free the space, download 361.68 GiB, build the ~120 MB image,
then start it, accept it and benchmark it. See "Desktop procedure".

## What it is

[`brandonmusic/deepseek-v41-flash-exl3-tr3-qec-flare`](https://huggingface.co/brandonmusic/deepseek-v41-flash-exl3-tr3-qec-flare),
branch `gb202`, is a **prepared Flare (Hyperflare) runtime package** of
DeepSeek-V4.1-Flash-1017. It is not a checkpoint: nothing is exported or compiled here.

- **Contents:**
  - a signed core (`model.safetensors`, the manifest plus 4 signatures)
  - 18,990 compiled SM120 kernels and 123 captured CUDA graphs for TP2 on two 96 GB SM120 cards
  - the weights
  - the publisher's own prebuilt runner (`runner/flare-linux-x86_64`, Hyperflare `main`
    `571a4471` plus tool-calling and vision fixes)
- **Weight formats:**
  - routed experts: 2.25 bpw TrellisMX (`procedural-npk`, E2M1 tensor-core operands, MXFP8
    activations, inline CSF scales)
  - non-expert weights: MXFP8 / BF16
  - attention: MLA in BF16, with an FP8 KV cache
  - draft head: NVFP4, with DSpark MTP drafting 7 tokens
  - Markov head: row-scaled FP8, with TP2 vocabulary-parallel sampling
- **Engram tables:** 188.8 GiB, FP8.
- **Text and images:** both, with a 1,048,576-token context and 16 slots.

Why try it: it is the same model family as the `deepseek` primary (ds4-native,
`deepseek-v4.1-flash-native`), and the numbers differ by a wide margin.

| | `deepseek` primary, ds4-native (ds41 runbook) | this package, card's numbers |
|---|---|---|
| Hardware | desktop | 2× RTX PRO 6000 at **600 W** |
| Single-stream decode | ~60–100 tok/s | **277.8 tok/s** (C=1) |
| Concurrent decode | | 715.9 tok/s (C=8), 1,014 tok/s (C=16) |
| Prefill | | ~24–25k tok/s, 8k–128k |
| KLD | | 0.1264 |
| Downstream scores | | GSM8K 96.5%, MMLU-Pro 91%, BFCL v4 Multiple 92% |

Desktop runs at 400 W per GPU, with PCIe relaxed ordering off and disk Engram, so expect
less than the card. How much less is the first question.

## Files

| file | role |
|---|---|
| `deepseek/ds41-trellismx/pins.sh` | every pin and the pure resolvers/verdicts (unit-tested) |
| `deepseek/ds41-trellismx/package.manifest` | all 116 files at the revision, `sha256 size path` |
| `deepseek/ds41-trellismx/download-ds41-trellismx.sh` | `--plan` (space), `--detach`/`--wait` (download), `--verify` (hash all, write marker) |
| `deepseek/ds41-trellismx/Dockerfile`, `build-ds41-trellismx-image.sh` | the runner on Debian 13 as uid 1000; refuses any other runner hash |
| `deepseek/ds41-trellismx/run-ds41-trellismx.sh` | `--preflight`, `--identity`, `--launch` |
| `deepseek/ds41-trellismx/switch-ds41-trellismx.sh` | `status`/`start`/`stop` through `glm53/hyperflare-switch.sh` |
| `tests/ds41-trellismx-contract.sh`, `tests/ds41-trellismx-unit.sh` | static contract; 2,224 unit and property checks (seeded, deterministic) |

## Pins

| what | value |
|---|---|
| repository @ revision | `brandonmusic/deepseek-v41-flash-exl3-tr3-qec-flare@6ce36cefa20b7f52037c908caebc6e37ed9a08bb` (branch `gb202`, 2026-12-01T18:13:16Z; `main` is the card only) |
| package | 116 files, 388,348,261,488 bytes (361.68 GiB): 172.26 GiB TP2 weights (80 layer files + 2 misc), 189.36 GiB deployment (8 Engram files, 4 state files per rank) |
| core `model.safetensors` | sha256 `fd6c1399…0265d` (13.4 MB; model id `dsv41-arm-b-225bpw-source`, recipe `deepseek41`) |
| runner | sha256 `e79ab6a28ae442b128a110a2e8c03a2ab856144009ddb7e052a4e0a334728c73` (`flare 0.0.0`; glibc ≥ 2.39; kernels built with CUDA 13.2) |
| publisher / signing key | `brandonmusic`; ed25519 key `24f61ada…2126f`, fingerprint `c9532088cde6bc3f565383e0b5ea897ff9319090f694049ec1ce68221045870f` |
| base image | `debian:trixie-slim@sha256:8aa5a7bf…35b44a0` (glibc 2.41) |
| image | `peterstorm/flare-ds41-trellismx:runner-e79ab6a28ae4` |
| container / served id | `ds41-flash-trellismx-tp2` / `deepseek-v4.1-flash-trellismx-tp2` |
| package root | `TRELLISMX_ROOT`, default `/models/nvme2/ds41-trellismx` (`package/` read-only, `flare-home/` trust store) |

Prepared settings, from the core and the card: TP2, 16 slots, 1,048,576-token context,
4,096-token row-sharded prefill, DSpark MTP with 7 drafts (verification widths 1–8), one
concurrent image.
- Per GPU: 88.36 GiB loaded and a 5.98 GiB KV budget.
- In total: 12.0 GiB of KV, or 6,771,968 tokens.
- Sampling is fixed by the core: temperature 1.0 and top-p 1.0. Requests may set
  `repetition_penalty` (1.0–1.1) and `seed`.

## Launch choices

`run-ds41-trellismx.sh` has four knobs. Each is a container label, so `--identity` changes
when any of them changes and the switch relaunches.

- **`EMBEDDING_TABLES`**: `disk` (the default) or `ram`.
  - With `disk`, flare reads the Engram tables from the package through io_uring, hence
    `seccomp=unconfined`.
  - `ram` needs 320 GiB of host RAM. It is refused on desktop's 96 GB.
- **`PREFIX_CACHE`**: `16G` by default, in whole GiB.
  - The card's 48G assumes the RAM that `ram` tables need.
  - The card says disk tables use about 70 GiB of host memory with 48G, so roughly
    22 GiB plus the prefix cache. The launch refuses when `MemAvailable` is below that.
- **`SCHEDULER`**: `balanced` by default. The card benchmarked `throughput`.
- **`PCIE_PERF_CHECK`**: `enforce` by default, or `bypass`.
  - Desktop has `NVreg_EnablePCIERelaxedOrderingMode=0`, so flare refuses PCIe TP2 unless
    the check is bypassed. GLM v17 is the same.
  - **Start it with `PCIE_PERF_CHECK=bypass` on desktop.** The card asks for relaxed
    ordering on (`RO=1`). Turning it on is a host change (a modprobe option and a reboot)
    and needs its own A/B.

Trust is unattended. On every start flare checks the core against `publisher.json`. The
pinned key and namespace (`--dangerously-approve-key`, `--dangerously-accept-publisher`)
grant execution trust, which is remembered in `flare-home/trust.toml`.

## Space

The download needs **393.68 GiB free** on the package's filesystem: 361.68 GiB for the
package plus a 32 GiB margin. The package must stay on local NVMe, because flare reads the
Engram tables from it while serving. That rules out `rpool`, which has about 31 GiB free.
`download-ds41-trellismx.sh --plan` measures and refuses without creating anything.

The last known free space on `/models/nvme2` is about 130 GiB, after the v17 cores were
exported on 2026-11-30. **About 265 GiB has to be freed.** The owner decides what goes.
Measure first:

```
df -B1 /models/nvme2
sudo du -sh /models/nvme2/* /models/nvme2/glm53-hyperflare/*
scripts/inference/deepseek/ds41-trellismx/download-ds41-trellismx.sh --plan
```

Candidates, cheapest loss first:

| candidate | size | what is lost |
|---|---|---|
| `/models/nvme2/bench/*` | measure | old benchmark receipts; copy the JSONs off first |
| v16 checkpoints (`glm53-hyperflare/glm53-fp4-local`, `…/glm53-uncensored`) | ~165 GiB + measure | re-exporting a v16 or v17 core needs a re-download first (v16 downloader); the cores themselves keep serving |
| v16 rollback packages in v16's Flare store (`glm53-fp4-local@gb202-tp2-202611291407`, `…291427`) | measure | the `glm`/`uncensored` rollback to v16. Free with `flare models remove MODEL@VERSION`, then `flare models gc` in the v16 image as uid 1000. Removing the directory frees nothing (v17 runbook: Space) |

Not candidates:
- `/models/nvme2/ds41/engram.ds4n`: 188.8 GiB that the `warmind` and `deepseek` primaries
  serve from. It holds the same Engram tables as this package, but in ds4-native's format,
  so the two cannot share storage.
- The v17 cores, which serve the `glm` and `uncensored` primaries.

## Desktop procedure

Run from the repository on desktop, after this branch merges and `git pull`. Each step is
safe while a primary serves, until step 5.

0. **Preconditions.**
   - `nvidia-smi` reports driver **595.x or newer**: the kernels need CUDA 13.2, and the
     desktop has 595.x.
   - The NVIDIA Container Toolkit works.
1. **Space.** Follow the steps above until `download-ds41-trellismx.sh --plan` prints
   `SPACE OK`.
2. **Download and verify.**
   - Run `download-ds41-trellismx.sh --wait`. It runs as a 3 GB-capped container, is
     resumable, and attaches if a download is already running.
   - 362 GiB over the house link takes hours. `--detach` returns at once; when the
     container exits 0, run `--verify` yourself.
   - Verification re-hashes all 116 files, which takes a few minutes. It then writes
     `package/.download-complete` and `~/.local/state/ds41/trellismx-package.txt`.
3. **Image.** Run `build-ds41-trellismx-image.sh` and expect `IMAGE OK`. No GPU is needed.
4. **Preflight.** Run `PCIE_PERF_CHECK=bypass run-ds41-trellismx.sh --preflight`. It checks
   the image labels, the package marker and manifest, and all 116 sizes, then prints the
   launch.
5. **Start.** Run `PCIE_PERF_CHECK=bypass switch-ds41-trellismx.sh start`. It idle-gates
   and stops the running primary, then launches at restart=no. It accepts the boot only if
   it is healthy, authenticated, serves exactly `deepseek-v4.1-flash-trellismx-tp2`,
   decodes "ready" and shows on the `:8011` bridge; then it promotes it. On any failure it
   restarts the primary.
6. **Record.**
   - The boot receipt is at `~/.local/state/ds41/trellismx-boot-receipt.txt`. Compare its
     `Plan cache.` and `Allocate cache.` lines with the card: 88.36 GiB loaded and a
     5.98 GiB KV budget per GPU, 6.77M KV tokens in total.
   - Read the container's RSS (`docker stats --no-stream ds41-flash-trellismx-tp2`)
     against the 22 GiB + `PREFIX_CACHE` estimate. Update `TRELLISMX_HOST_BASE_GIB` from
     the measurement.
7. **Smoke.**
   - A tool call, a multi-turn chat with reasoning, and one image (`image_url` data URL).
   - Pi: `pi --model desktop-vllm/deepseek-v4.1-flash-trellismx-tp2` works only once a
     catalog entry exists. Until then use curl, with the key from `~/.config/ds4-flash/api-key`.
8. **Benchmark.**
   - Stop reclaw's traffic first; see the v17 runbook, step 6.
   - Then run:

     ```
     P=scripts/inference/shared/probe-hyperflare-throughput.py
     python3 $P --key-file ~/.config/ds4-flash/api-key --rounds c1,c4,c8,prefill --prefill-sentences 750 --retries 12 --out /models/nvme2/bench/ds41-trellismx/disk-22k.json
     python3 $P --key-file ~/.config/ds4-flash/api-key --rounds prefill --prefill-sentences 2800 --retries 8 --out /models/nvme2/bench/ds41-trellismx/disk-80k.json
     ```

   - Optionally repeat with `SCHEDULER=throughput` (the card's setting).
   - The `deepseek` primary's numbers are in the ds41-1017-native runbook.
9. **Back to a primary:** `switch-ds41-trellismx.sh stop && switch-primary.sh deepseek` (or
   whichever primary was running). `switch-primary.sh` refuses while this profile holds the
   GPUs.

## Open questions (answer on desktop)

1. **Disk Engram speed.** Is decode bound by Engram row reads from the chipset-attached
   NVMe (~6.5–7 GB/s)?
   - Compare c1 decode with the card's 277.8 tok/s, keeping 400 W and RO=0 in mind.
   - `--embedding-table-cache-size` defaults to 4 GiB of row cache and is the knob to try
     next. It is not in the run script yet, because no measurement asks for it.
2. **The generation gate** asks for "ready" with `reasoning_effort: low` and
   `max_tokens: 64`.
   - The card says flare maps `reasoning_effort`.
   - If DeepSeek's thinking uses up the 64 tokens, the gate still passes when "ready" is in
     `reasoning_content`.
   - If the boot is refused at this step, read the reply in the error before changing the
     gate.
3. **Identity line.** Offline, flare shows the identity as "Unverified" and still accepts
   the pinned key: the identity is a lookup of `publisher.json` on `main`. Online it should
   say otherwise. It is informational either way.
4. **Relaxed ordering.** This is the card's `RO=1`; it is an A/B on its own, as for GLM v17.
5. **Promotion.** If it beats the `deepseek` primary, make it a primary in a separate change:
   `switch-primary.sh`, `pi/models.json` and the INDEX primaries table.

## Offline verification (2026-12-04, laptop)

- **Manifest.**
  - The HF tree API for revision `6ce36cef…` lists 116 files and 388,348,261,488 bytes.
  - The 103 LFS files carry their sha256 as the LFS oid.
  - The 13 small git files were downloaded and hashed.
  - The runner, the core and `publisher.json` were downloaded and match the manifest.
  - The runner's sha256 matches the one the card states.
- **Runner.**
  - `--help` and `run --help` were read in a container with no network. They give the
    flags used here: `--dangerously-approve-key`, `--dangerously-accept-publisher`,
    `--trust-store`, `--api-key-file`, `--served-model-name`, `--embedding-table-storage`,
    `--bypass-performance-check`.
  - `inspect --unverified --all` gives the deployment: `gb202-tp2`, 16 slots, the 1M
    context, the frontend (DSML tools, `<think>` reasoning) and the reproduction arguments.
  - The kernels carry "Cuda compilation tools, release 13.2".
- **Trust.** The package was laid out sparse at full size (real headers, 59 MB on disk).
  - The core's 4 signatures verify.
  - A different key is refused: "must exactly match the authenticated key and namespace".
  - The pinned fingerprint is accepted. It is the sha256 of the 32-byte public key, and
    the contract recomputes it.
- **Rehearsal of the launch.**
  - The image was built with `build-ds41-trellismx-image.sh` (`RUNNER_DIR`), and a runner
    with one byte appended fails the build at `sha256sum -c`.
  - `run-ds41-trellismx.sh --preflight` passed against the stub package. Its exact
    `Launch:` arguments then ran in the image as uid 1000. The rank state files were real,
    about 0.5 GiB.
  - It printed `Verify core. 4 signatures`, then `Verify stored data. 461.5 MiB`, then
    `Signing key accepted for brandonmusic`, then `Prepare model. 2 ranks`, and stopped
    only at `Initialize GPUs: libcuda.so.1: cannot open shared object file`. There is no
    GPU on the laptop.
  - The trust store was written to `flare-home/trust.toml`, owned by the operator.
- **Refusals.** `EMBEDDING_TABLES=ram` is refused on a small host, and `--plan` measures
  without creating anything.
