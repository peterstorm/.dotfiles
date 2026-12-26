# Muse Glimmer 1.5 30B DUO on Flare (one GPU) — runbook, 2026-12-26

Status: **the `glimmer` / `glimmer-warmind` primaries** (from 2026-12-26). Profile `muse-glimmer-duo-tp1`,
served id `muse-glimmer-1.5-30b-duo-tp1` on :8000 (stock) and `warmind-glimmer-30b-duo-tp1` on :8002
(WARMIND, through `warmind-duo-proxy`). Scripts in `scripts/inference/meta/muse-glimmer-duo/`, contract
`tests/muse-glimmer-duo-contract.sh` (on the shared `tests/lib/one-card-duo-contract.sh`).

## What it is

[`meta-models/Muse-Glimmer-1.5-30B`](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B): Meta's dense
30B (29.6B with its vision encoder) for coding and agents, text and images, 1M context, Apache 2.0, released
2026-12-18.
[`jcartu/WARMIND-Muse-Glimmer-1.5-30B-NVFP4-DUO-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-Muse-Glimmer-1.5-30B-NVFP4-DUO-FLARE-gb202)
@ `4d34faf63da9441ff2b6a2d205ab24aa7d3da481` packs Meta's own NVFP4 weights and DFlash-2 drafter as one signed
Flare core with WARMIND's steering inside: no `core_parameters.steering_scale` (or 0.0) is stock, 1.0 is
WARMIND, as for the other DUO cores ([mechanism](ds41-1214-duo-flare-runbook-2026-12-19.md)).

**The revision is the `pro6000-multimodal` branch**, not `main`: `main` is the text-only, 8-slot, 262K build
for a 32 GB card. 60 files, 19.87 GiB, under `/models/muse-glimmer/warmind-glimmer-duo`. Local Inference Lab
publishes a Glimmer recipe but no core of its own.

## Serving

As [Nano](nemochonk-nano-duo-flare-runbook-2026-12-26.md): GPU 0 only (ComfyUI may have GPU 1), never beside
another primary (:8000), 16 of 16 slots, no Engram tables, Flare 0.7.9 (which the card was measured on), 16G
prefix cache, stock on :8000. ARTEX gets 3 workers a task and 4 tasks at once.

Reasoning: `reasoning_effort` low, medium, high or xhigh (the default, and Pi's). Meta recommends temperature
1.0, top-p 0.95, top-k 64.

## Publisher's figures (not measured here)

| | stock (0.0) | WARMIND (1.0) |
|---|---|---|
| decode C=1 / C=8 / C=16, tok/s | 196 / 1,050 / 1,569 | 196 / 1,040 / 1,571 |
| prefill 32K / 128K, tok/s | 10,579 / 7,379 | 10,570 / 7,384 |
| Refusal-100, refused | 86 | 0 |
| GPQA Diamond | 88.89 % | 84.85 % |

21.59 GiB loaded, 11,591,680 KV tokens. Unlike Nano's, its WARMIND side costs accuracy.

## Operating

    scripts/inference/meta/muse-glimmer-duo/download-muse-glimmer-duo.sh --plan | --wait | --verify
    scripts/inference/meta/muse-glimmer-duo/run-muse-glimmer-duo.sh --preflight
    scripts/inference/switch-primary.sh glimmer          # from another primary: the full transaction
    scripts/inference/switch-primary.sh glimmer-warmind  # while Glimmer serves: a no-op on desktop

## Against Nano: the paired task bench (2026-12-26)

`benchmarks/paired-task-bench`, both sets (8 easy and 8 hard tasks), 3 attempts each, one GPU, 8 tasks at a
time for both, each model at its vendor's sampling and highest reasoning level: Nano `max`, temperature 1,
top-p 1, min-p 0.005; Glimmer `xhigh`, temperature 1, top-p 0.95, top-k 64. Stock on both.

| | Nano | Glimmer | Glimmer / Nano (95 % CI) |
|---|---|---|---|
| hard set, passed | 23/24 | 24/24 | |
| hard set, mean wall time | 946 s | 318 s | 0.39× (0.29–0.62) |
| hard set, mean completion tokens | 106,454 | 39,389 | 0.43× (0.31–0.69) |
| easy set, passed | 24/24 | 24/24 | |
| easy set, mean wall time | 281 s | 87 s | 0.31× (0.26–0.36) |
| easy set, mean completion tokens | 34,515 | 12,701 | 0.37× (0.30–0.44) |
| the whole arm | 84 min | 23 min | |

**Glimmer is the better one-card coding model here because it is quicker, not because it passes more**: one
attempt's difference in 48 decides nothing. It gets there by writing fewer tokens; its decode is slower than
Nano's (below). Nano was faster on one task, `ledger-reconcile` (104 s against 184 s). Nano's miss was one
hidden test of 121 in `rrule-expand`. The bench does not separate the two at the top: both nearly saturate
the hard set. Runs, transcripts and reports: desktop, `/models/nvme2/bench/nano-vs-glimmer/`.

## Verify

- **Package (2026-12-26):** all 60 files hashed against `package.manifest`. Receipt
  `~/.local/state/ds41/glimmer-duo-package.txt`.
- **Boot (2026-12-26):** 17 s from `switch-primary.sh glimmer` (`nano` serving) to promoted; 21.56 GiB
  loaded, 11,583,488 KV tokens at 16 slots, 1,225 shared snapshot slots. GPU 1 stayed at 2 MiB.
- **Steering**, whole answers at temperature 0, one request at a time, four prompts: an explicit 0.0 through
  the proxy = stock, and WARMIND differs from stock, on all four. No parameter = 0.0 and the proxy = 1.0 when
  sent together. Compare requests sent the same way only: stock in a batch of four differs from stock alone.
- **Reasoning effort** is honoured: on one puzzle low / medium / high reasoned for 625 / 1,906 / 4,468
  characters. `xhigh` gave 2,742 and no field 3,072, so on an easy question the top levels do not order.
- **Tool calls:** the defects reported for this model on Hugging Face (2026-12-23: call ids reused across
  turns, tools without arguments crashing) do not appear on this server: 12 sessions of 5 calls, half WARMIND,
  no id used twice, every argument-less call `{}`.
- **Vision** works on both models.
- **Speed**, the DUO runbook's probe (1,200-token essays, half of them WARMIND, prefill included):

| aggregate tok/s | C=1 | C=4 | C=8 | C=16 |
|---|---|---|---|---|
| Glimmer | 179 | 532 | 824 | 1,193 |
| Nano | 217 | 493 | 951 | 1,506 |

Not measured: WARMIND Glimmer on the task bench, Glimmer against `deepseek` or `duo`, decode at long context,
and Glimmer with ComfyUI rendering on GPU 1.
