# GLM-5.3 v18 — upstream Hyperflare v0.7.2 re-pin, 2026-12-08 (the GLM primaries once promoted)

## What it is

v17's profile re-pinned to **Hyperflare's v0.7.2 release** and the
**recipes/FlashInfer mains of that hour**, with every core exported with the
**NVFP4 MTP draft quantization** (recipes #174). Same shape as v17: upstream
NVIDIA Hyperflare (not the AzallazA fork v16 runs), the Local Inference Lab
row-sharded prefill (recipes PR #55, FlashInfer PR #151 — v17's history), the
two local patches (host embedding, row-shard headroom), TP2 on the two RTX
PRO 6000 Blackwells, three prefill modes. `VARIANT` picks the checkpoint
(`hyperflare-variants.sh`), `PREFILL` the prefill path, `EMBEDDING` the token
embedding placement, `DRAFT_QUANT` the MTP draft precision:

| | |
|---|---|
| container | `glm53-flash-hyperflare-tp2-v18` |
| served id | `glm-5.3-flash-hyperflare-tp2-v18` |
| uncensored | `glm53-flash-hyperflare-tp2-v18-uncensored` / `glm-5.3-flash-hyperflare-tp2-v18-uncensored` |
| checkpoint dir | `glm53-fp4-local/` (v16 variant, gate: the downloader's `--verify`), `glm53-uncensored/` (gate: `convert-receipt.json`) |
| image | `peterstorm/glm53-hyperflare-upstream:hfi6c4fef40-hfrb4d815a7-fi1350807a-rp63c17b8d-cu132` |
| state root | `V18_ROOT`, default `/models/nvme2/glm53-hyperflare-v18` (the second NVMe, like v17's) |
| pins | `scripts/inference/glm53/glm53-v18-hyperflare/pins.sh`, the only place a commit or the patch-set digest is written |
| contract | `tests/glm53-flash-hyperflare-tp2-v18-contract.sh`, `tests/glm53-v18-hyperflare-unit.sh` |

## Pins, and why each is what it is

| source | commit | why |
|---|---|---|
| NVIDIA/hyperflare-inference | `6c4fef4076fb52045cd1395552bcf4d3b9256ed8` | the **v0.7.2 release**, 2026-12-08 17:03Z (tag object `077f925e`). Over v0.5.0 (v17's pin): #816 (cuInit VA bookends, verified on SM120 RTX PRO 6000), #754 (ignition benchmark capture groups on dedicated streams — the PyTorch 2.14.1 cuBLAS workspace clobber), #861 (Jinja checkpoint hints survive mapping `.get()` and first/last), #867 (disk-restore wait fix; inert here, no `--prefix-cache-disk`), #696 (parallel Engram loading; DS4.1-side) |
| local-inference-lab/hyperflare-recipes | `b4d815a7c91bf691d3b7035f8de19ecf0a8ac280` | main 2026-12-08: the GLM work — **#174** (opt-in NVFP4 MTP draft head + projection quantization), **#107** (two-term A4 activation quantization for routed prefill), **#172** (shared zero_addend priming buffer, empty forward scratch), **#173** (KDA prefill output norm fused into the MXFP8 o_proj) — plus deepseek41's unified TP1/2/4 exports (#218/#168/#254, inert for GLM) and qwen38 compressed-tensors NVFP4 (#223) |
| local-inference-lab/flashinfer | `1350807a0808dea317abb30d387a6503e893d401` | main 2026-12-08: **#276** (the DSA indexer no longer deadlocks when shared paged scratch holds non-zero bytes — the GPU-hang class), #262 (SM120 mamba_ssd vectorization + PDL), #283 (MLA MXFP8 WO fusion; DSV4/DSV41, inert for GLM's KDA), #278/#280 (MXFP4-CSF A16 scale clamp; compact-N64 W4A8 silent-corruption fix) |

The recipes' own `uv.lock` at `b4d815a7` resolves Hyperflare to
`31e273c80282ba5792a7496b56792bd1ea11bf6d` (#867, 2026-12-08 17:41Z) — **one commit past
the v0.7.2 release**, and inert for this profile (nothing runs `--prefix-cache-disk`). The Dockerfile re-locks
both `[tool.uv.sources]` entries onto the exact pins and asserts every
hyperflare-inference and flashinfer source in the resolved lock; the moved
package versions land in `relock.diff` beside the lock. The lock also pins
**torch 2.14.1+cu132** (the `pytorch-cu132` index), which is why the base
image moved to `nvidia/cuda:13.2.1-devel-ubuntu24.04` — the flashinfer/b12x
JIT compiles against the image's nvcc.

What the re-pin is expected to buy (projections from the PRs' own numbers;
**verify with the bench below**, receipts in `/models/nvme2/bench/v18/`):

- **decode +10–20%** from #174: each MTP draft step reads a 1.83× smaller
  head, 3.56× smaller `eh_proj`, 1.83× smaller layer-45 `o_proj`; target
  verification stays exact. Cost: ~170 MiB/rank persistent draft head.
- **quality, measured**: #107 drops full-vocab prefill KLD 0.05738 → 0.04372
  (−23.8%) and lifts top-1 match 91.01% → 92.23% on the FP4-Local checkpoint,
  at +8.4 MiB MoE prefill scratch.
- **prefill +2–4%** from #172/#173: the 553 MiB MLA context slab is no longer
  zeroed 11× per chunk, the KDA output norm fuses into the MXFP8 `o_proj`
  (bitwise-exact), redundant staging copies are gone. These were GB10-motivated;
  our GDDR7 box gains less.

## Patches (rebased for v18)

Same two, re-expressed against recipes `b4d815a7` (whose `bootstrap.py`,
`recipe.py` and `weights.py` all moved under the draft-quantization work):

- `0001-glm53-host-embedding.patch` — `--host-embedding`: the 1.18 GiB/GPU
  token embedding in core-mapped host memory (`core_storage.host_allocate`
  still exists at `6c4fef40`). Exported by default (`EMBEDDING=host`).
- `0002-glm53-row-shard-headroom.patch` — `--row-shard-headroom`: the
  planner's chunk headroom priced at `prefill_chunk / TP` rows under
  row-sharded attention, the opt-in that lets `PREFILL=rowshard` export at
  TP2 (measured, not derived — the patch header has the why and the
  2026-11-29 numbers).

Pinned by the sha256 of their concatenated bytes,
`V18_RECIPES_PATCHES_DIGEST` (`rp63c17b8d…` in the image tag): the build
script, the Dockerfile and the image label all check it.

## Export

```
VARIANT=v16 PREFILL=pipelined bash scripts/inference/glm53/export-glm53-flash-hyperflare-tp2-v18.sh
```

- `VARIANT`: `v16` (default) or `uncensored`.
- `PREFILL`: `pipelined` (default, `--row-shard-prefill` alone, 8192-token
  chunks), `rowshard` (PR #55's row-sharded prefill and attention, 12288-token
  chunks, `--row-shard-headroom`, text-only at four slots — the TP2 ceiling
  the headroom patch makes possible), `baseline` (upstream's head-sharded
  4096-token control).
- `EMBEDDING`: `host` (default) or `device` (upstream's placement; the A/B
  that buys 19% of KV at ~1% prefill).
- `DRAFT_QUANT`: `nvfp4` (default — `--draft-head-quantization nvfp4
  --draft-projection-quantization nvfp4`) or `off` (checkpoint precision, the
  v17 shape, the decode A/B).
- One receipt per variant×mode: `core-<variant>-<prefill>.txt` under
  `V18_ROOT`, naming the core and all three pinned sources;
  `v18_receipt_core` refuses a core whose receipts name other commits.
- The export's flags are the image's CLI's, not the last profile's. v17's
  `--mtp-only` does not exist at the v0.7.2 recipes (MTP-only graphs are the
  default; `--include-no-mtp` is the opt-in the export must not pass), and the
  first v18 window died on it in one second. A GPU-free dry parse that works
  goes through the **recipe alias**: `docker run … python -m hyperflare_recipes.cli
  export glm-5.3-flash <flags>` (`export glm-5.3-flash --help` lists them). With
  a checkpoint path — even a nonexistent one — the CLI resolves the model before
  it parses the recipe's own flags, so a bad flag is not reported. Once the
  flags parse it stops at "cannot enumerate GPUs"; run a known-bad flag first as
  the positive control.

The export refuses while a GPU holds more than 1 GiB (stop everything first;
`systemctl --user stop reclaw.service` on homelab if its chat traffic would
arrive mid-export) and unless `V18_ROOT` holds the checkpoint's size plus 10%.

### The window: one command, no session at the end

The window — stop the primaries, export, cut over to v18 — is the
stop-and-export driver's, run detached on desktop so an ssh drop or a closed
session cannot kill a mid-flight export:

```bash
EXPORT_WRAPPER_NAME=export-glm53-flash-hyperflare-tp2-v18.sh \
START_AFTER_EXPORT=switch-glm53-hyperflare-tp2-v18.sh \
CUTOVER_PCIE_PERF_CHECK=bypass \
  bash scripts/inference/glm53/launch-glm53-export.sh v16
```

All three are part of the window. `EXPORT_WRAPPER_NAME` is required: the launcher
has no default exporter, because a bare launch on 2026-12-08 ran v16's exporter
and had to be killed.

The launcher ships the committed `glm53` directory — with `scripts/inference/shared`
and `machines/desktop/default.nix`, which the cutover's scripts source and the
workstation gate walks up to find — to desktop, starts the
driver under setsid with stdin detached, and returns the preflight verdict.
The driver stops the primaries (only containers named
`glm53-flash-hyperflare-tp2-*`), waits for both GPUs to go idle, exports, then
— on success — runs the v18 switcher's transactional start (launch, accept,
promote) instead of restoring what it stopped; a cutover that does not verify
restores the stopped primaries. Poll from anywhere:

```bash
ssh desktop cat /tmp/glm-export-v16.status
ssh desktop tail /tmp/glm-export-v16.log
```

`done <package> (serving via switch-glm53-hyperflare-tp2-v18.sh)` means :8000
answers with the v18 id and the bench can start. The outage is the export
itself (~30–60 min): nothing serves during it — reclaw runs on github-copilot,
ARTEX and pinned pi sessions see the gap. Without `START_AFTER_EXPORT` the
driver restores what it stopped (v17 back, v18 not started); the manual route
(`switch-glm53-hyperflare-tp2-v17.sh stop`, export, `…-v18.sh start`) stays
possible but needs a session at the end.

## Run, switch, primaries

```
PREFILL=pipelined PCIE_PERF_CHECK=bypass bash scripts/inference/glm53/switch-glm53-hyperflare-tp2-v18.sh start
```

`switch-glm53-hyperflare-tp2-v18.sh` is v16's transaction (launch at
`restart=no`, accept only a boot that is healthy, authenticated, serves the
v18 id, decodes the asked-for word and shows on the :8011 bridge, then
promote; restore the previous profile on any failure).
`switch-primary.sh` starts it with `PREFILL=pipelined
PCIE_PERF_CHECK=bypass` fixed. `interactive` (the TTFT guard) remains a fork
feature upstream does not have: SCHEDULER is `balanced` (default) or
`throughput`. The desktop PCIe performance preflight stays bypassed — the
workstation fails one of `flare doctor`'s checks
(`NVreg_EnablePCIERelaxedOrderingMode=0`), and every v17 number was measured
with the bypass; the container carries the choice as a label.

## Bench (the promotion gate)

Same probe and settings as v17's 2026-11-29 receipts
(`probe-hyperflare-throughput.py`, TP2, 400 W/GPU, `SCHEDULER=balanced`,
`PCIE_PERF_CHECK=bypass`, reclaw stopped), receipts in
`/models/nvme2/bench/v18/`. v17's baseline (fourth pin, pipelined + host
embedding, DRAFT off): prefill 11,323 / 11,235 / 10,974 tok/s at ~22K / ~80K /
~160K; decode 182.1 / 362.3 / 496.7 tok/s at c1 / c4 / c8; KV 2,342,912
tokens. Promote when prefill is within noise of v17 (the projection says
+2–4%, not more), decode improves (the projection says +10–20% — this is the
number the re-pin exists for), and the quality probe agrees with #107's KLD
result. `PREFILL=rowshard` and `DRAFT_QUANT=off` are the A/B arms.

## Disk and the core store

The v18 state root starts empty; a core needs roughly the checkpoint's size
(~165 GiB) plus margin. The dealign conversion source (182 GiB) was deleted
on 2026-12-08 — the export reads the converted `glm53-uncensored/`
checkpoint, never the raw source, and the converter accepts its own output as
an equivalent source.

The old v17 core store
(`/models/nvme2/glm53-hyperflare-v17/flare-home/.cache/flare/cores`, 336 GiB
of blobs) is **not** reclaimed before the export: those blobs are the
rollback's cores, and NVMe2's free space (309 GiB on 2026-12-08) covers the
v18 core without it. GC only after v18 is promoted and has soaked — drop the
cores v18 replaced; keeping v17's pipelined + uncensored cores is the
fast-rollback option (minutes instead of a 30–60 min re-export). v16's
checkpoints (`glm53-fp4-local`, `glm53-uncensored`) stay — every future
export reads them.

## Rollback

The v17 image and its receipts stay on desktop until v18 is promoted and
soaked. Rollback is `switch-glm53-hyperflare-tp2-v17.sh start` (the v17
cores still serve), or, if the v17 core store was already reclaimed, a
re-export from the v17 pins (the v17 runbook has the procedure; ~30–60 min).

## Re-pin history

v14 spark TP2 → v15 qad2 TP2 → v16 Hyperflare fork → v17 upstream v0.5.0
(2026-11-27..30; PRs #55 and #151, the row-sharded prefill work,
`ROW_SHARD_ATTENTION_MIN_TOKENS_PCIE=12288`, `EMBEDDING=device` as the A/B
arm, the fourth-pin receipt discipline) — all in
`glm53-flash-hyperflare-tp2-v17-runbook-2026-11-27.md`. v18 keeps that shape
and the receipt/contract discipline.
