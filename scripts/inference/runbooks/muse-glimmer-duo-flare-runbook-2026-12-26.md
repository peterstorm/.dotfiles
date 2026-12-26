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
