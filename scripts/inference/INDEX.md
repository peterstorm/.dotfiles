# scripts/inference — index

The map for this folder. Three sources of truth, in this order of authority:

1. **Runbooks** (`runbooks/`, archived ones in `runbooks/archive/`) — *why*: rationale, measured
   decisions, history of a profile.
2. **Contract tests** (`../../tests/*-contract.sh`, `*-unit.py`) — *pins*: image digests, commits,
   file lists, flags. If a launcher and its contract disagree, the contract wins.
3. **Launchers** (this tree) — *executors*: they implement what the pins declare and the runbooks
   justify.

## Primaries (the models Pi offers)

One engine on both GPUs at a time; switch with
`switch-primary.sh [toggle|PRIMARY|status]`
([runbook](runbooks/switch-primary-runbook-2026-11-19.md)).

| primary | served id | engine | launcher | runbook | contract / unit tests | key pins |
|---|---|---|---|---|---|---|
| `glm` | `glm-5.3-flash-hyperflare-tp2-v18` | Hyperflare v18: upstream v0.7.2 + recipes main (GLM #107/#172/#173/#174: two-term A4 prefill, NVFP4 MTP draft quantization) + FlashInfer main, pipelined prefill, host embedding (since 2026-12-08; v17 before) | `glm53/switch-glm53-hyperflare-tp2-v18.sh` → `run-glm53-flash-hyperflare-tp2-v18.sh` (VARIANT=v16; switch-primary fixes PREFILL=pipelined, PCIE_PERF_CHECK=bypass) | [v18 runbook](runbooks/glm53-flash-hyperflare-tp2-v18-runbook-2026-12-08.md) | `glm53-flash-hyperflare-tp2-v18-contract.sh`, `glm53-v18-hyperflare-unit.sh`, `switch-primary-unit.sh` | `glm53/glm53-v18-hyperflare/pins.sh` (hfi `6c4fef40` = Hyperflare v0.7.2, hfr `b4d815a7`, fi `1350807a`, recipes patches `rp63c17b8d`, CUDA 13.2.1), core `glm53-fp4-local@gb202-tp2-202612082051`, checkpoint `nvidia/GLM-5.3-Flash-FP4-Local@76348ddb` on `/models/nvme2`; cores under `/models/nvme2/glm53-hyperflare-v18` (`V18_ROOT`) |
| `uncensored` | `glm-5.3-flash-hyperflare-tp2-v18-uncensored` | Hyperflare v18, same launcher (VARIANT=uncensored) | same switcher | v18 runbook; the conversion in the v16 runbook's *Variant: uncensored* and the `glm53/hyperflare-variants.sh` header | same contracts | dealignai NVFP4 `@745aac2` → `glm53-uncensored-convert.py` → its v18 core, exported by the window of 2026-12-08 (v18 runbook) |
| `deepseek` | `deepseek-v4.1-flash-1214-trellismx-tp2` | Local Inference Lab's unmodified Flare 0.7.5, TP2, DSpark MTP7, disk Engram (16K-record dataset) with a 32G row cache, 8 slots, 10.30M KV; Pi caps the context at 400K of 1M (since 2026-12-16; no toggle counterpart) | `deepseek/ds41-1214-trellismx/switch-ds41-1214-trellismx.sh` → `run-ds41-1214-trellismx.sh`: wrappers that run the shared `ds41-trellismx/` scripts with `TRELLISMX_PROFILE=1214` (`select-pins.sh`; switch-primary clears every knob, fixes PCIE_PERF_CHECK=bypass); `download-ds41-1214-trellismx.sh` | [ds41-1214-trellismx runbook](runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md) | `ds41-1214-trellismx-contract.sh`, `ds41-trellismx-contract.sh`, `ds41-trellismx-unit.sh`, `switch-primary-unit.sh` | `deepseek/ds41-1214-trellismx/pins.sh` (sources 1017's): `local-inference-lab/DeepSeek-V4.1-Flash-1214-TrellisMX-2.35bpw-FLARE@41a528b8` (core v4, 201M-token QAD; TP2 closure: 140 files, 358.28 GiB, `package.manifest`), Flare 0.7.5 image `sha256:9316fad2…`, signing key `937c0143…`; package under `/models/ds41/trellismx-1214` (own dataset: Engram tables in 16K records) |
| `deepseek-1214` | `deepseek-v4.1-flash-1214-native` | ds4-native + Maya, its own container `ds41-1214-native`, served from 1214's own released Checkpoint (no GGUF), 4 Lanes, 262K (since 2026-12-15; toggles with `warmind`) | `deepseek/ds41-1214-native/run-ds41-1214-native.sh` (WEIGHTS=deepseek; switch-primary sets it); `download-ds41-1214.sh`, `build-ds41-1214-native.sh` (layout, store, backbone, prune, engram, warmind) | [ds41-1214-native runbook](runbooks/ds41-1214-native-runbook-2026-12-14.md) | `ds41-1214-native-contract.sh`, `inference-gpu-session-unit.sh`, `switch-primary-unit.sh`, ds4-native repo tests | `deepseek/ds41-1214-native/pins.sh`: `deepseek-ai/DeepSeek-V4.1-Flash-1214@8108c1f4` (`checkpoint.manifest`, 66 files, 510.3 GB), engine `0162e12` (peterstorm/ds4-native#3), Maya `b3fa99ec`; store and Backbone under `/models/ds41/native-1214`, Checkpoint and Engram copy under `/models/nvme2/ds41-1214` |
| `warmind` | `warmind-1214-native` | ds4-native + Maya, its own container `ds41-1214-warmind-native`: `deepseek-1214` with jcartu's WARMIND-1214 Backbone (132 dense tensors abliterated, every other byte DeepSeek's), 4 Lanes, 262K; toggles with `deepseek-1214`; ARTEX runs it after `/switch warmind` (since 2026-12-17; refuses to start until `build-ds41-1214-native.sh warmind` has fetched and checked its Backbone) | same launcher, WEIGHTS=warmind (switch-primary sets it); `build-ds41-1214-native.sh warmind` (fetch + `verify-derivative-backbone.py` against DeepSeek's Backbone) | [ds41-1214-native runbook](runbooks/ds41-1214-native-runbook-2026-12-14.md), *WARMIND-1214* | `ds41-1214-native-contract.sh`, `test_ds41_1214_verify_derivative_backbone.py`, `switch-primary-unit.sh` | `deepseek/ds41-1214-native/pins.sh`: `jcartu/WARMIND-1214@d0b47064`, its edit rule (layers 4-36 `attn.wo_b`/`ffn.shared_experts.w2`, 132 tensors); Backbone at `/models/ds41/native-1214/warmind/` |
| `duo` | `deepseek-v4.1-flash-1214-duo-tp2` (:8000) | jcartu's WARMIND-1214 DUO **v4.0** core (PAIR8K 2.60 bpw, QAD v2.2) on Flare 0.7.9 (LIL's 0.7.5 image + the upstream v0.7.9 binary), `gb202-tp2-dcp2` 100 % resident, DCP=2 KV, 8 of 16 slots, MTP7, vision; **stock 1214** at `steering_scale` 0.0 (no server-wide default); Pi caps 400K (since 2026-12-25; the TrellisMX 2.65 bpw DUO from 2026-12-19 before it) | `deepseek/ds41-1214-duo/switch-ds41-1214-duo.sh` → `run-ds41-1214-duo.sh` (`TRELLISMX_PROFILE=duo` through the shared `ds41-trellismx/` scripts); `download-ds41-1214-duo.sh`; image: `TRELLISMX_PROFILE=duo ds41-trellismx/build-ds41-trellismx-image.sh` (`Dockerfile.flare-binary`) | [ds41-1214-duo runbook](runbooks/ds41-1214-duo-flare-runbook-2026-12-19.md), *v4.0* | `ds41-1214-duo-contract.sh`, `ds41-trellismx-contract.sh`, `switch-primary-unit.sh`, `warmind-duo-proxy-unit.py`, Pi's `primary-switch` tests | `deepseek/ds41-1214-duo/pins.sh` (sources 1017's): `jcartu/WARMIND-1214-BVT33-PAIR8K-DUO-v4.0-TP2-FLARE-gb202@5589ba8d` (100 files, 374.87 GiB, `package.manifest`), Flare v0.7.9 `1eb3ad45` (tarball sha256 `e6cbc172…`), publisher `jcartu`, signing key `52bdd3a8…`; package under `/models/ds41/warmind-1214-duo-v4` |
| `duo-warmind` | `warmind-1214-duo-tp2` (:8002) | **the same container**: WARMIND-1214, `steering_scale` 1.0 added per request by `warmind-duo-proxy` (`machines/desktop/warmind-duo-proxy.nix`), which answers 503 unless :8000 serves the DUO id. `duo` ↔ `duo-warmind` reloads nothing (Pi: `/switch` or toggle from a DUO session; ARTEX follows via its `desktop-primary` profile's base URL) | Pi provider `desktop-warmind` | same | same | `deepseek/ds41-1214-duo/warmind_duo_proxy.py` |

Engine code lives in its own repos, pinned by commit: `~/dev/ds4-native` (the engine; GitHub
`peterstorm/ds4-native`) and Project Maya (donor server, vendored checkout under `/models/ds41/`).
Flare is the publisher's image, pinned by digest.
The dotfiles own deployment: launchers, pins, runbooks, contracts, systemd bridges.

## In preparation (catalogued, not yet a primary)

A profile here has its launcher, contract and runbook, but no switch-primary entry or Pi model:
it joins the primaries once it has served and been checked. None at present.

The 2.65 bpw packages (jcartu's DUO v2.1, `duo` 2026-12-19 to 12-25, and Local Inference Lab's non-DUO v7 it
was cloned from) were retired for the DUO v4.0 on 2026-12-25; the DUO runbook has the deletion steps.
The 2.35 bpw DUO v2.0 was dropped on 2026-12-17 because ARTEX could not steer it
(`ds41-1214-native-runbook-2026-12-14.md`, *WARMIND-1214*); `warmind-duo-proxy` is what ARTEX lacked.

## Retired 2026-12-16: every DeepSeek-V4.1-Flash-1017 profile

`warmind` (`warmind-1017-native`), the 1017 `deepseek` (`deepseek-v4.1-flash-native`) and `trellis`
(`deepseek-v4.1-flash-trellismx-tp2`) left the primaries and Pi's catalog; `deepseek` is now 1214's
TrellisMX package. **Their weights were deleted** the same day (the 1017 GGUF, Expert store, Backbones,
WARMIND v1.0/v1.1, HF checkpoint pieces, the Store replica and Engram copy on nvme2, and the 1017
TrellisMX package), so their launchers' preflights now refuse. The scripts stay: the 1017 TrellisMX
scripts serve 1214 through `select-pins.sh`, the 1214 native launcher reuses the 1017 one's Maya patch,
and both containers remain catalogued so every switcher quiesces them. Bringing one back means
downloading and rebuilding per its runbook.

## Rollback profiles (catalogued, never primaries)

Started and stopped only by their own switcher; `switch-primary.sh` refuses while one holds the
GPUs, so returning to a primary is `… stop` then `switch-primary.sh PRIMARY`.

**v16 and v17 no longer start:** their exported cores were deleted on 2026-12-14 to make room for
DeepSeek-V4.1-Flash-1214 (`/models/nvme2/glm53-hyperflare-v17`, and v16's packages under
`/models/glm53-hyperflare`). Their scripts stay because v18 builds on v16's (the image, the export,
the uncensored conversion). Rolling back now means exporting a core again (their runbooks).

| profile | served id | engine | launcher | runbook | contract / unit tests | key pins |
|---|---|---|---|---|---|---|
| GLM-5.3 v16 (`glm53-flash-hyperflare-tp2-v16`, `…-tp2-uncensored`): the `glm`/`uncensored` primaries until 2026-12-01, kept as their rollback | `glm-5.3-flash-hyperflare-tp2-v16`, `…-tp2-uncensored` | Hyperflare (AzallazA fork), `VARIANT=v16\|uncensored` | `glm53/switch-glm53-hyperflare-tp2-v16.sh` → `run-glm53-flash-hyperflare-tp2-v16.sh` | [v16 runbook](runbooks/glm53-flash-hyperflare-tp2-v16-runbook-2026-11-13.md) | `glm53-flash-hyperflare-tp2-v16-contract.sh` | image `peterstorm/glm53-hyperflare:ac9136b-fi113-cu131` (fork + FlashInfer #113), checkpoint `nvidia/GLM-5.3-Flash-FP4-Local@76348ddb`, package receipts. v17's `PREFILL=baseline\|rowshard` modes are test runs in v17's own containers (v17 runbook) |
| GLM-5.3 v17 (`glm53-flash-hyperflare-tp2-v17`, `…-v17-uncensored`): the `glm`/`uncensored` primaries 2026-12-01 to 2026-12-08, kept as their rollback | `glm-5.3-flash-hyperflare-tp2-v17`, `…-v17-uncensored` | Hyperflare v17: upstream v0.5.0 + recipes #55 + FlashInfer #151, `VARIANT=v16\|uncensored` | `glm53/switch-glm53-hyperflare-tp2-v17.sh` → `run-glm53-flash-hyperflare-tp2-v17.sh` | [v17 runbook](runbooks/glm53-flash-hyperflare-tp2-v17-runbook-2026-11-27.md) | `glm53-flash-hyperflare-tp2-v17-contract.sh`, `glm53-v17-hyperflare-unit.sh` | `glm53/glm53-v17-hyperflare/pins.sh` (hfi `0a8c20f4`, hfr `18c9055e`, fi `86c9f67a`, recipes patches `rpdf219453`), cores under `/models/nvme2/glm53-hyperflare-v17` (`V17_ROOT`) |

## Runbook map (live)

| family | runbook |
|---|---|
| ds4-native | `ds41-1214-native-runbook-2026-12-14.md` (the `deepseek-1214` primary: DeepSeek-V4.1-Flash-1214 from its own Checkpoint), `ds41-1017-native-runbook-2026-11-19.md` (retired 2026-12-16 with its weights: warmind + the 1017 deepseek, the native engine's history) |
| glm53 | `glm53-flash-hyperflare-tp2-v18-runbook-2026-12-08.md` (the `glm`/`uncensored` primaries since 2026-12-08: Hyperflare v0.7.2, NVFP4 MTP draft; the measured bench), `glm53-flash-hyperflare-tp2-v17-runbook-2026-11-27.md` (v17, their rollback since 2026-12-08; row-sharded prefill A/B), `glm53-flash-hyperflare-tp2-v16-runbook-2026-11-13.md` (v16 + uncensored variant, their rollback; v14/v15 rollback sections inside), `glm53-flash-spark-tp2-v14-runbook-2026-09-19.md`, `glm53-flash-qad2-tp2-v15-runbook-2026-10-16.md`, `glm53-flash-exl3-k4-vllm-sm120-v10-runbook-2026-08-31.md` (exl3 rollback pin) |
| qwen38 | `qwen38-27b-runbook-2026-08-18.md`, dflash2 (runbook, official, vllm-official, tp1-bf16kv-v3), flash-next fp8 v1/v2, blackfrost bf16 |
| deepseek | `ds4-infernal-invocation-r18-runbook-2026-08-22.md` (r18 rollback), `ds4-flash-vision-r21-v1-runbook-2026-09-01.md`, `ds4-flash-vision-karmic-kraken-v1-runbook-2026-09-21.md`, `ds41-1017-maya-exl35-runbook-2026-10-21.md` (EXL3 predecessor), `ds41-1214-trellismx-flare-runbook-2026-12-16.md` (the `deepseek` primary since 2026-12-16: 1214's TrellisMX package, the 16K dataset, measured speed), `ds41-1214-duo-flare-runbook-2026-12-19.md` (the `duo`/`duo-warmind` primaries: WARMIND-1214 DUO, v4.0 PAIR8K 2.60 bpw on Flare 0.7.9 since 2026-12-25, 2.65 bpw before it; the steering proxy), `ds41-trellismx-flare-runbook-2026-12-13.md` (the 1017 TrellisMX package, `trellis` 2026-12-13 to 12-16, retired with its weights; the paired bench method) |
| ops | `new-desktop-install.md`, `gpu-inference-crash-triage.md` |
| creative (out of inference scope, kept here for one home) | `comfyui-*`, `minimax-h3-*`, `muse-*`, `local-ai-video-script-runbook.md`, `qwen-image-*`, `gaming-desktop.md`, `h3-motion-context-resize-v1.1.md` |

`archive/` holds runbooks of superseded versions and dated research/plan/trial notes (glm53 exl3
v1–v9, nvfp4-v2, the Maya Q8 trial, qwen38 topk research, exl3 5.05bpw plan, v2 safety plan,
dflash2 candidate trial). They are records of their date — paths inside them are not rewritten.

## Conventions

- **A variant is not shippable until its runbook exists in the same commit.** New launcher + new
  contract test + new (or updated) runbook, or the switcher refuses it in review.
- Every launcher sources `shared/inference-api-key.sh`; the API key never enters Docker arguments
  or inherited environment (see the README below for the full list).
- Runbook file names carry their date: `<profile>-runbook-<yyyy-mm-dd>.md`. A new deployment of
  the same profile appends a section to the existing runbook; a new engine or storage generation
  gets a new file.
- The primaries table above is the only place that has to stay current; everything else may lag
  one version, `archive/` never has to be updated.
