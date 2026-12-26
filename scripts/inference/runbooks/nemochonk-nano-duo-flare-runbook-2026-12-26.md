# NemoChonk Nano-95B DUO on Flare (one GPU) — runbook, 2026-12-26

Status: **the `nano` / `nano-warmind` primaries** (from 2026-12-26). Profile `nemochonk-nano-duo-tp1`,
served id `nemochonk-nano-95b-duo-tp1` on :8000 (stock) and `warmind-nano-95b-duo-tp1` on :8002
(WARMIND, through `warmind-duo-proxy`). Scripts in `scripts/inference/mistral/nemochonk-nano-duo/`,
contract `tests/nemochonk-nano-duo-contract.sh`.

## What it is

[`mistralai/NemoChonk-Nano-95B-A7B-Preview`](https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview)
is Mistral 5 Nano: 95.2B parameters, 6.7B active, text and images, 1M context. It is a **preview**, under
Mistral's own open-weight licence (read it before any use beyond this desk).
[`jcartu/WARMIND-NemoChonk-Nano-95B-DUO-FLARE-gb202`](https://huggingface.co/jcartu/WARMIND-NemoChonk-Nano-95B-DUO-FLARE-gb202)
v3.5.1 @ `651bfadfc2feb1ad8bdfadfd8e16e8aae185ddd6` packs it as one signed Flare core with WARMIND's
steering inside: no `core_parameters.steering_scale` (or 0.0) is stock Nano, 1.0 is WARMIND. The mechanism,
proxy and trust key are the WARMIND-1214 DUO's
([its runbook](ds41-1214-duo-flare-runbook-2026-12-19.md)).

The package holds two deployments. This profile downloads and serves **`gb202-tp1`**, one card (operator's
choice, 2026-12-26: "for one card please"): 48 files, 56.89 GiB, under `/models/nemochonk/warmind-nano-duo`.
`gb202-tp2` (both cards, 25.17M KV tokens, ~400 tok/s at C=1 by the card) would be a re-pin of the closure,
`TRELLISMX_GPUS` and the manifest.

## Serving

- **GPU 0 only.** GPU 1 stays free, so ComfyUI (pinned to GPU 1) can run beside it: the workstation gate
  checks only the card a profile names, and `comfyui-qwen21`'s own guard lets this container be.
  A switch from here to a two-card primary is refused, with Nano still serving, until ComfyUI is stopped.
  `CUDA_DEVICE_ORDER=PCI_BUS_ID` makes flare's GPU 0 the same card as nvidia-smi's.
- **Not beside another primary.** All of them take :8000, and the others fill both cards.
- **16 of 16 slots.** The card reports 6,905,856 KV tokens at C=16, and sixteen conversations at Pi's 400K
  cap need 6.4M. ARTEX gets 3 workers a task and 4 tasks at once.
- **No Engram tables**, so `EMBEDDING_TABLES=none` and no row cache; speculation is the core's own.
- **Flare 0.7.9**, the image the WARMIND-1214 DUO built (the card was measured on 0.7.7).
- **No `--core-parameter`**, though the card's command sets steering 1.0: :8000 is stock.
- Prefix cache 16G in host RAM (the card's example uses 4G).

Reasoning: Mistral's card names `reasoning_effort` low, high and max (default high). Pi sends the field
as it is and defaults to max; it does not send DeepSeek's `thinking` field. Mistral recommends
temperature 1.0, top-p 1.0, min-p 0.005.

## Publisher's figures (`gb202-tp1`; not measured here)

| | stock (0.0) | WARMIND (1.0) |
|---|---|---|
| decode C=1 / C=8 / C=16, tok/s | 259 / 1,214 / 1,809 | 251 / 1,211 / 1,834 |
| prefill 32K / 128K, tok/s | 31,977 / 29,639 | 31,707 / 29,500 |
| Refusal-100, refused | 83 | 0 |
| GPQA Diamond (measured on `gb202-tp2`) | 89.90 % | 90.91 % |

59.81 GiB loaded and 34.47 GiB KV on the card.

## Operating

    scripts/inference/mistral/nemochonk-nano-duo/download-nemochonk-nano-duo.sh --plan | --wait | --verify
    scripts/inference/mistral/nemochonk-nano-duo/run-nemochonk-nano-duo.sh --preflight
    scripts/inference/switch-primary.sh nano          # from another primary: the full transaction
    scripts/inference/switch-primary.sh nano-warmind  # while Nano serves: a no-op on desktop

In Pi, `/switch nano` ↔ `/switch nano-warmind` (or toggle from a Nano session) reloads nothing.

## Verify

- **Package (2026-12-26):** all 48 files hashed against `package.manifest`, whose sha256 values are the
  Hub's. Receipt `~/.local/state/ds41/nano-duo-package.txt`.
- **Boot (2026-12-26):** 19 s from `switch-primary.sh nano` (`duo` serving) to promoted; 59.79 GiB loaded,
  6,914,048 KV tokens at 16 slots, 877 shared snapshot slots. GPU 1 stayed at 2 MiB.
- **Steering**, first token's top-5 logprobs, one request at a time, three prompts: no parameter = 0.0,
  the proxy = 1.0, and an explicit 0.0 through the proxy = stock, each with a difference of 0.0000; 1.0
  differs from stock on all three. An old proxy that does not know Nano answers 503, never stock as WARMIND.
- **Reasoning effort** is honoured: on one puzzle low / high / max reasoned for 313 / 1,131 / 2,824
  characters, and no field gave 643. The text comes back as `reasoning_content`.
- **Tool calls and vision** worked on both models; Pi read a file and answered at `low` and `max`.
- **Speed**, the DUO runbook's probe (1,200-token essays, half of them WARMIND, prefill included):

| aggregate tok/s | C=1 | C=4 | C=8 | C=16 |
|---|---|---|---|---|
| Nano, one GPU | 217 | 493 | 951 | 1,506 |
| `duo` v4.0, both GPUs (2026-12-25) | 207 | 452 | 667 | – |

**Task bench (2026-12-26):** 47 of 48 attempts passed, against 48 of 48 for `glimmer`, which took 0.3–0.4×
the time ([Glimmer runbook](muse-glimmer-duo-flare-runbook-2026-12-26.md)).

Not measured: a task bench against `deepseek` or `duo`, decode at long context, and Nano with ComfyUI
rendering on GPU 1.
