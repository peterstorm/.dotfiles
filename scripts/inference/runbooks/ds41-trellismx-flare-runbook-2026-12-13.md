# DeepSeek-V4.1-Flash TrellisMX 2.35 bpw on Flare (gb202-tp2) — 2026-12-13 (test profile)

## Status

**Prepared on the laptop on 2026-12-13 while desktop was off. Not yet run on GPUs.**
Later the same day on desktop: space freed, image built, download started, the paired
bench's `native` arm run (see "Desktop log").

The official Local Inference Lab release replaces the 2.25 bpw community package this
profile first pinned (runbook of 2026-12-04, removed; its pins are in git history).

Everything that does not need desktop is done and checked:
- the pins, the TP2 closure manifest, the image and the scripts;
- the trust path;
- the exact launch, rehearsed up to GPU initialisation;
- the download's file selection, dry-run against the pinned revision.

What is left needs desktop:
1. Free the space.
2. Download 359.84 GiB.
3. Build the image (a ~120 MB pull).
4. Start it, accept it, smoke it.
5. Benchmark it against the `deepseek` primary with the paired task bench.

See "Desktop procedure".

## What it is

[`local-inference-lab/DeepSeek-V4.1-Flash-1017-TrellisMX-2.35bpw-FLARE`](https://huggingface.co/local-inference-lab/DeepSeek-V4.1-Flash-1017-TrellisMX-2.35bpw-FLARE),
branch `gb202`, is a **signed Flare runtime package** of DeepSeek-V4.1-Flash-1017. It is
not a checkpoint: nothing is exported or compiled here.

- **Routed experts:** 2.350 bpw hybrid TrellisMX (2.389 with inline CSF scales). A
  4-rate alphabet is allocated per expert; all 384 experts per layer are kept.
- **Dense carriers:** MXFP8, trained with full-rank QAD-v5 over 100.66M tokens.
- **Vision and DSpark MTP:** kept.
- **Context and slots:** 1,048,576-token context, 16 slots.

One core (`model.safetensors`, 4 signatures) carries three deployments. The weights are
shared at `LCM=2`, so no deployment duplicates them.

| deployment | GPUs | this profile |
|---|---|---|
| `gb202-tp2` | 2 × 96 GB, resident | **yes** |
| `gb202-tp2-pool` | 2 × 96 GB, `--pool-vram` offload | no |
| `gb202-tp1-pool` | 1 × 96 GB, tiered offload | no |

The download fetches only the TP2 closure (145 of 169 files, 359.84 of 370.52 GiB):
- the root files;
- `model.safetensors`;
- `weights/{shared,shard-00,shard-01,tp2}`;
- `deployments/gb202-tp2`.

`--deployment gb202-tp2` selects it explicitly. Its signatures verify against the closure
alone (see the offline verification).

The runtime is the publisher's unmodified **Flare 0.7.4** image, pinned by digest:
`ghcr.io/local-inference-lab/flare@sha256:4a43375c…`, NVIDIA `hyperflare-inference`
`1204b6d1`. This replaces the 2.25 package's bespoke runner.

## Quality

Everything here is the publisher's measurement. None of it has been reproduced locally:
the paired task bench (below) is the local check.

**KLD against the BF16 reference** (FP64 on B200, `windows-8192`, 128 × 8K):

| package | KLD (95% CI) | top-1 | `agentic` domain | `swe` domain |
|---|---|---|---|---|
| 3.00 bpw TrellisMX (does not fit TP2) | 0.0920 | 91.27% | 0.384 | |
| **2.35 bpw TrellisMX (this profile)** | **0.1070** (0.083–0.133) | **90.34%** | **0.423** | 0.198 |
| 2.25 bpw community package (previous pin) | 0.1264 (0.100–0.158) | 89.51% | | |

The overall mean hides the shape. The median KLD is 0.0056: most tokens are nearly
exact. The `agentic` domain is 4× the mean and 76× the median, and agentic tool use is
what the `deepseek` primary serves.

**SWE-bench Verified** (the same stratified 100 tasks, a 65-turn agentic harness, live
Flare serving):

| model | resolved (Wilson 95%) | 15 min–1 h tasks | tool calls (valid) |
|---|---|---|---|
| native MXFP4, TP4 (what ds4-native serves, exactly) | **57/100** (47–66%) | 26/52 | 4,159 (100%) |
| 3.00 bpw | 53/100 (43–63%) | 25/52 | 4,184 (99.71%) |
| **2.35 bpw (this profile)** | **51/100** (41–61%) | **19/52** | 4,301 (99.44%) |

- **The gap is not significant at n = 100.** The 3.00 package's paired McNemar against
  MXFP4 gives p = 0.344, and its gap is smaller than this one's. The 2.35 point estimate
  is 6 points lower, and the loss sits in the medium tasks (19/52 against 26/52).
- **It works harder for the same task.** It made 3.4% more tool calls than MXFP4, and
  24 of them were invalid against 0.
- **The card does not report tokens or wall-clock per task.** For a quantised model those
  decide whether 3× the tokens per second is also 3× the tasks per hour.

The 2.35 package's live top-5 token agreement with native MXFP4 is 97.3%, against 92.5%
for the 2.25 package.

**Speed on the card** (2 × RTX PRO 6000 at 600 W, RAM Engram):

| | ds4-native `deepseek` primary (desktop) | 2.35 bpw `gb202-tp2` (card) |
|---|---|---|
| decode, C=1 | ~84–91 tok/s | 277–279 tok/s |
| decode, C=4 / C=8 / C=16 | | 588 / 787 / 1,105–1,180 tok/s |
| cold prefill, 32K–128K | ~3.4k tok/s | 32.6–32.7k tok/s |
| KV | | 11.8 GiB, 7.03M tokens |

Desktop runs at 400 W per GPU, with PCIe relaxed ordering off and **disk** Engram (96 GB
of RAM), so expect less than the card.

**The question this profile answers:** at equal task outcomes, how many times faster per
task is TrellisMX on desktop, and does it lose tasks the exact MXFP4 model solves?
`benchmarks/paired-task-bench` measures both.

## Files

| file | role |
|---|---|
| `deepseek/ds41-trellismx/pins.sh` | every pin, the TP2 closure patterns, the pure resolvers and verdicts (unit-tested) |
| `deepseek/ds41-trellismx/package.manifest` | the 145 closure files at the revision, `sha256 size path` |
| `deepseek/ds41-trellismx/download-ds41-trellismx.sh` | `--plan` (space), `--detach`/`--wait` (download the closure only), `--verify` (hash all, write marker) |
| `deepseek/ds41-trellismx/Dockerfile`, `build-ds41-trellismx-image.sh` | the pinned Flare 0.7.4 image, with uid 1000's home mapped; checks labels, passwd and `flare --version` |
| `deepseek/ds41-trellismx/run-ds41-trellismx.sh` | `--preflight`, `--identity`, `--launch` |
| `deepseek/ds41-trellismx/switch-ds41-trellismx.sh` | `status`/`start`/`stop` through `glm53/hyperflare-switch.sh` |
| `tests/ds41-trellismx-contract.sh`, `tests/ds41-trellismx-unit.sh` | static contract; unit and property checks (seeded, deterministic) |
| `benchmarks/paired-task-bench/` | the paired A/B against the `deepseek` primary |

## Pins

| what | value |
|---|---|
| repository @ revision | `local-inference-lab/DeepSeek-V4.1-Flash-1017-TrellisMX-2.35bpw-FLARE@72268d7daeb4b5943e16bc135f719a4fef510662` (branch `gb202`; `main` is the card only) |
| deployment | `gb202-tp2` |
| package (TP2 closure) | 145 files, 386,370,913,372 bytes (359.84 GiB); the manifest's sha256 is `252b8521…14c3` |
| core `model.safetensors` | sha256 `cf0bb320…9089`, 13,522,969 bytes, 4 signatures |
| publisher / signing key | `local-inference-lab` (Local Inference Lab, Inc.); ed25519 key `ff28cd31…c37d`, fingerprint `937c0143f6856d3ee8ad164f62e3d804bd825d7a8750d0accb9a5849f703a8c1` |
| runtime | `ghcr.io/local-inference-lab/flare@sha256:4a43375c7258f30a1c641ca9c19c5e15cc1811b78efdae05a0657ef5b4d7d3fe` (`flare 0.7.4`, revision `1204b6d1e03941487feb877e937a622cb47aea5b`) |
| image | `peterstorm/flare-ds41-trellismx:flare-0.7.4-4a43375c7258`, derived only to map uid 1000's home to `/flare-home` |
| container / served id | `ds41-flash-trellismx-tp2` / `deepseek-v4.1-flash-trellismx-tp2` |
| package root | `TRELLISMX_ROOT`, default `/models/nvme2/ds41-trellismx` (`package/` read-only, `flare-home/` trust store) |

What the core declares (`flare inspect`):
- 16 requests over 2 ranks, 1,048,576-token context, 8,192-token prefill chunks;
- speculation widths 1–8;
- sampling fixed at temperature 1.0 and top-p 1.0.

The run passes the card's serving arguments (`TRELLISMX_CARD_ARGS`): 16 concurrent, MTP 7
drafts with adaptive verification (budget 64, alpha 1.0), and `--kv-cache-limit memory`.

## Launch choices

`run-ds41-trellismx.sh` has five knobs. Each is a container label, so `--identity` changes
when any of them changes and the switch relaunches.

- **`EMBEDDING_TABLES`**: `disk` (the default) or `ram`.
  - With `disk`, flare reads the Engram tables from the package through io_uring, hence
    `seccomp=unconfined`.
  - `ram` needs 320 GiB of host RAM and is refused on desktop's 96 GB.
- **`ROW_CACHE`**: the Engram row cache, `--embedding-table-cache-size`. Default `32G`, in
  whole GiB; `0G` disables it.
  - The card's disk example uses `112G` on a host with 70–150 GiB.
  - On desktop, 112G does not fit beside the prefix cache. The launch refuses it.
- **`PREFIX_CACHE`**: `16G` by default, in whole GiB. The card uses `32G`.
- **`SCHEDULER`**: `balanced` by default, as in the card's quick start; or `throughput`.
- **`PCIE_PERF_CHECK`**: `enforce` by default, or `bypass`.
  - Desktop has `NVreg_EnablePCIERelaxedOrderingMode=0`, so flare refuses PCIe TP2 unless
    the check is bypassed. GLM v17 is the same.
  - **Start it with `PCIE_PERF_CHECK=bypass` on desktop.** Turning relaxed ordering on is a
    host change (a modprobe option and a reboot) and needs its own A/B.

**The host memory gate.** The launch refuses unless `MemAvailable` covers:
- `TRELLISMX_HOST_BASE_GIB` (18 GiB, an estimate that leaves out both caches);
- plus `ROW_CACHE` and `PREFIX_CACHE`.

The defaults need 66 GiB. Measure the base on desktop (procedure step 6) and update the
pin.

**Trust is unattended.** On every start flare checks the core against `publisher.json`.
The pinned key and namespace (`--dangerously-approve-key`, `--dangerously-accept-publisher`)
grant execution trust, which is remembered in `flare-home/trust.toml`. `--no-advertise`
keeps flare off mDNS.

## Space

The download needs **391.84 GiB free** on the package's filesystem: 359.84 GiB for the
closure plus a 32 GiB margin.
- The package must stay on local NVMe, because flare reads the Engram tables from it
  while serving. That rules out `rpool`, which has about 31 GiB free.
- `download-ds41-trellismx.sh --plan` measures and refuses without creating anything.

**Done 2026-12-13.** Measured before: 347.6 GiB free (not the ~130 GiB last recorded
after the v17 export on 2026-11-30), so 44 GiB short. The owner chose to delete the v16
checkpoints (331 GiB); `/models/nvme2` then had 677.8 GiB free and `--plan` printed
`SPACE OK`. XFS returns deleted space in the background: `df` showed 442 GiB at first and
677.8 GiB some 20 s later, so re-measure before concluding a delete freed less than its
size. The owner decides what goes. Measure first:

```
df -B1 /models/nvme2
sudo du -sh /models/nvme2/* /models/nvme2/glm53-hyperflare/*
scripts/inference/deepseek/ds41-trellismx/download-ds41-trellismx.sh --plan
```

Candidates, cheapest loss first:

| candidate | size | what is lost |
|---|---|---|
| `/models/nvme2/bench/*` | measure | Old benchmark receipts. Copy the JSONs off first. |
| v16 checkpoints (`glm53-hyperflare/glm53-fp4-local`, `…/glm53-uncensored`) | 166 + 165 GiB | **Deleted 2026-12-13.** Re-exporting a v16, v17 or v18 core now first needs a re-download (v16 downloader; the uncensored build also its conversion). The exported cores keep serving: the v18 launcher mounts only its own Flare store. |
| v16 rollback packages in v16's Flare store (`glm53-fp4-local@gb202-tp2-202611291407`, `…291427`) | measure | The `glm`/`uncensored` rollback to v16. Free them with `flare models remove MODEL@VERSION`, then `flare models gc` in the v16 image as uid 1000. Removing the directory frees nothing (v17 runbook: Space). |

Not candidates:
- `/models/nvme2/ds41/engram.ds4n`: 188.8 GiB that the `warmind` and `deepseek` primaries
  serve from. It holds the same Engram tables as this package, but in ds4-native's format,
  so the two cannot share storage.
- The v18 cores (`glm53-hyperflare-v18`), which serve the `glm` and `uncensored`
  primaries, and the v17 cores (`glm53-hyperflare-v17`), their rollback.

## Desktop procedure

Run from the repository on desktop, after this branch merges and `git pull`. Every step
is safe while a primary serves, until step 5.

0. **Preconditions.**
   - `nvidia-smi` reports driver **595.x or newer**: Flare 0.7.4's kernels need CUDA 13.2,
     and desktop has 595.x.
   - The NVIDIA Container Toolkit works.
1. **Space.** Follow "Space" until `download-ds41-trellismx.sh --plan` prints `SPACE OK`.
2. **Image.** Run `build-ds41-trellismx-image.sh` and expect `IMAGE OK`.
   - No GPU and no package are needed, so it can run while the download does.
3. **Download and verify.**
   - Run `download-ds41-trellismx.sh --wait`. It runs as a 3 GB-capped container, is
     resumable, attaches if a download is already running, and fetches only the TP2
     closure.
   - 360 GiB over the house link takes hours. `--detach` returns at once; when the
     container exits 0, run `--verify` yourself.
   - Verification re-hashes all 145 files, then writes `package/.download-complete` and
     `~/.local/state/ds41/trellismx-package.txt`.
4. **Preflight.** Run `PCIE_PERF_CHECK=bypass run-ds41-trellismx.sh --preflight`.
   - It checks the image labels, the package marker, the manifest and all 145 sizes.
   - Then it prints the launch.
5. **Start.** Run `PCIE_PERF_CHECK=bypass switch-ds41-trellismx.sh start`.
   - It idle-gates and stops the running primary, then launches at restart=no.
   - It accepts the boot only if it is healthy, authenticated, serves exactly
     `deepseek-v4.1-flash-trellismx-tp2`, decodes "ready" and shows on the `:8011`
     bridge. Then it promotes it.
   - On any failure it restarts the primary.
6. **Record.**
   - The boot receipt is at `~/.local/state/ds41/trellismx-boot-receipt.txt`. Compare its
     `Plan cache.` and `Allocate cache.` lines with the card: 11.8 GiB, 7.03M KV tokens.
   - Read the container's RSS (`docker stats --no-stream ds41-flash-trellismx-tp2`).
     Compare it with 18 GiB + `ROW_CACHE` + `PREFIX_CACHE`, and set
     `TRELLISMX_HOST_BASE_GIB` from the measurement.
7. **Smoke.**
   - A tool call, a multi-turn chat with reasoning, and one image (an `image_url` data URL).
   - Pi: `pi --model desktop-vllm/deepseek-v4.1-flash-trellismx-tp2` works only once a
     catalog entry exists. Until then use curl, with the key from
     `~/.config/ds4-flash/api-key`.
8. **Throughput.**
   - Stop reclaw's traffic first; see the v17 runbook, step 6.
   - Then run:

     ```
     P=scripts/inference/shared/probe-hyperflare-throughput.py
     python3 $P --key-file ~/.config/ds4-flash/api-key --rounds c1,c4,c8,prefill --prefill-sentences 750 --retries 12 --out /models/nvme2/bench/ds41-trellismx/disk-22k.json
     python3 $P --key-file ~/.config/ds4-flash/api-key --rounds prefill --prefill-sentences 2800 --retries 8 --out /models/nvme2/bench/ds41-trellismx/disk-80k.json
     ```

   - Optionally repeat with `SCHEDULER=throughput`.
9. **Paired task bench** (`benchmarks/paired-task-bench`, README there).
   - Both arms use temperature 1 and top-p 1, which the TrellisMX core fixes. The arms run
     one after the other into one results file; a re-run resumes.

     ```
     cd benchmarks/paired-task-bench && bun install
     bun src/cli.ts validate
     bun src/cli.ts run --arm trellismx --model deepseek-v4.1-flash-trellismx-tp2 --temperature 1 --top-p 1 --reps 3
     switch-ds41-trellismx.sh stop && switch-primary.sh deepseek
     bun src/cli.ts run --arm native --model deepseek-v4.1-flash-native --temperature 1 --top-p 1 --reps 3
     bun src/cli.ts report --a native --b trellismx --out results/native-vs-trellismx.md
     ```

   - Before the full run, read one transcript per arm
     (`results/transcripts/<arm>/*.json`). Both must show reasoning and well-formed tool
     calls. If one server needs a request field to think, add it with `--extra-body` on
     both arms, under new arm names.
   - Copy the report into this runbook.
10. **Back to a primary:** `switch-ds41-trellismx.sh stop && switch-primary.sh deepseek`
    (or whichever primary was running). `switch-primary.sh` refuses while this profile
    holds the GPUs.

## Open questions (answer on desktop)

1. **Disk Engram speed.** Is decode bound by Engram row reads from the chipset-attached
   NVMe (~6.5–7 GB/s)?
   - Compare c1 decode with the card's 277 tok/s, keeping 400 W, RO=0 and the 32G row
     cache (the card used 112G) in mind.
   - `ROW_CACHE` is the knob. Raising it means lowering `PREFIX_CACHE`, or proving the
     base is smaller than 18 GiB.
2. **Quality at equal settings.** Does the paired bench reproduce the card's direction,
   with MXFP4 ahead on outcome and TrellisMX far ahead on time per task? What do the
   tokens per task do?
3. **The generation gate** asks for "ready" with `reasoning_effort: low` and
   `max_tokens: 64`.
   - The 2.25 runner mapped `reasoning_effort`; check that 0.7.4 does too.
   - If the boot is refused at this step, read the reply in the error before changing the
     gate.
4. **Identity line.** Offline, flare shows the identity as "Unverified" and still accepts
   the pinned key: the identity is a lookup of `publisher.json` on `main`. Online it
   should say otherwise. It is informational either way.
5. **Relaxed ordering.** The card's `RO=1` is an A/B on its own, as for GLM v17.
6. **Promotion.** If it wins on time per task without losing tasks, make it a primary in a
   separate change: `switch-primary.sh`, `pi/models.json` and the INDEX primaries table.

## Desktop log (2026-12-13)

The branch was copied to desktop (`~/.dotfiles-ds41-trellismx-235`) before merging; the
steps below ran from there.

- **Power and state.** Desktop was off; reclaw's `workstation-power.ts on` booted it. The
  `glm` primary (v18) came back at boot.
- **Step 1, space.** See "Space": the v16 checkpoints were deleted, 677.8 GiB free.
- **Step 2, image.** `IMAGE OK`, `flare 0.7.4`, image `sha256:eee37a34…`, 119.5 MB.
- **Step 3, download.** Started with `--detach` at 08:58 CET (07:58 UTC). It ran at about 15 MiB/s over
  desktop's Wi-Fi (both Ethernet ports unplugged), so 360 GiB takes about 7 hours. Writes
  that slow do not contend with ds4-native's reads from the same NVMe, which is why the
  `native` arm ran during the download.
- **Step 9, `native` arm first.** `switch-primary.sh deepseek` (53 s, ready at once). A
  one-episode smoke into a scratch file passed in 115 s with reasoning returned and 0
  broken tool calls; ds4-native does not report reasoning tokens separately
  (`reasoningTokens: null`). No `--extra-body` is needed. The full arm then ran with the
  runbook's command.
- **Task fixes after 7 native episodes.** `lru-ttl-cache` and `json-pointer` failed on
  points their prompts left open (the model's reading was defensible), so the arm was
  stopped. An audit of every hidden assertion against its prompt tightened five prompts.
  The five changed tasks' records went to `results/pilot/` (local); the two unchanged
  tasks' records stayed valid, and the arm resumed with 22 episodes pending. Stopping it
  had left its sandbox and lock behind, so `run` now cleans both up on SIGINT/SIGTERM
  (bench README).
- **`native` arm, 10:47.** 23 of 24 passed, mean 222 s and 16,785 completion tokens per
  episode, 3 broken tool calls in all. The one failure, `lru-ttl-cache` rep 1, missed the
  2 s timing bound by 3.5 ms; the reference solution itself takes 1.9–2.0 s there, so the
  bound was flaky. It is now 12 s (a whole-cache scan per call takes 76–97 s), and the
  three `lru-ttl-cache` episodes were moved to `results/pilot/` and run again.

## Offline verification (2026-12-13, laptop)

- **Manifest.**
  - The HF tree API for revision `72268d7d…` lists 169 files and 370.52 GiB.
  - The TP2 closure is 145 files and 386,370,913,372 bytes. Every LFS file carries its
    sha256 as its oid.
  - The small git files were downloaded and hashed: the core, `publisher.json`, the
    config, the card, `CREDITS.md` and `LICENSE`.
  - The unit test checks that every manifest path is in the closure, and that the
    tp1/pool files are not.
- **Download selection.**
  - The generated `hf download … --include` command was run with `--dry-run` in the
    pinned Python container.
  - It reported "Will download 145 files (out of 145) totalling 386.4G".
- **Image.**
  - `build-ds41-trellismx-image.sh` built `peterstorm/flare-ds41-trellismx:flare-0.7.4-4a43375c7258`.
  - The checks passed: the labels, uid 1000's home at `/flare-home`, and `flare --version`
    = `flare 0.7.4`.
- **Trust.** The closure was laid out sparse at full size, with real safetensors headers
  fetched by range and truncated to size (600 MB on disk).
  - `inspect` verified the 4 signatures and read the deployment: 16 requests, 2 ranks,
    the 1M context, temperature fixed at 1.
  - Running with a different key was refused.
  - The pinned fingerprint was accepted. It is the sha256 of the 32-byte public key, and
    the contract recomputes it.
- **Rehearsal of the launch.**
  - `run-ds41-trellismx.sh --identity` and `--preflight` passed against the sparse
    package. The exact `Launch:` arguments then ran in the image as uid 1000.
  - It printed `Signature: Valid`, then `Verify stored data. 549.6 MiB`, then
    `Signing key accepted for local-inference-lab`, then `Prepare model. 2 ranks`.
  - It stopped only at `Initialize GPUs: libcuda.so.1: cannot open shared object file`.
    There is no GPU on the laptop.
  - The trust store was written to `flare-home/trust.toml` (mode 600, owned by the
    operator).
- **Refusals.**
  - `EMBEDDING_TABLES=ram` is refused on a small host.
  - `ROW_CACHE=32GiB` (not whole-GiB syntax) is refused.
  - A missing package file fails the preflight.
  - `--plan` measures without creating anything.
