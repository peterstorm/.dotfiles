# ds41-1214-native runbook — DeepSeek-V4.1-Flash-1214 on ds4-native, from its own Checkpoint (2026-12-14)

DeepSeek-V4.1-Flash-1214 (`deepseek-ai/DeepSeek-V4.1-Flash-1214@8108c1f4`, released 2026-12-12)
served by ds4-native on the desktop's two RTX PRO 6000s, as `deepseek-v4.1-flash-1214-native` on
:8000. This is the first profile whose every served byte the engine derives itself from DeepSeek's
released safetensors (the **Checkpoint**). No GGUF is used: none exists for 1214, and the engine
no longer needs one.

**Status (2026-12-17):** the launcher also serves the `warmind` primary: jcartu's WARMIND-1214
with everything else of this profile (`WEIGHTS=warmind`, its own container; *WARMIND-1214* below).
Built and checked the same day (1261 Backbone tensors, the 132 declared ones edited, every other byte
DeepSeek's), then served once as a test switch, which answered, before `deepseek` came back.

**Status (2026-12-15):** the `deepseek-1214` primary: `switch-primary.sh deepseek-1214` (or
`/switch deepseek-1214` in Pi) starts it through this launcher on the ds4-native path, and Pi
offers `desktop-vllm/deepseek-v4.1-flash-1214-native` (262,144-token context). It had no toggle
counterpart until WARMIND-1214 (2026-12-17).

**Status (2026-12-14):** not yet a primary. The Checkpoint is downloading. A one-off pipeline on
the desktop (`ds41-1214-build.service`, below) waits for the download, then:

1. verifies the download;
2. installs the engine;
3. builds the Expert store, Backbone, Engram layout file and Engram copy;
4. preflights.

Once it had served, it joined `switch-primary.sh` and Pi's model list (2026-12-15).

Pins (`deepseek/ds41-1214-native/pins.sh`, checked by `tests/ds41-1214-native-contract.sh`):

| Pin | Value |
|---|---|
| Checkpoint | `REPO@REV` with `checkpoint.manifest`: 66 files, 510,310,666,512 bytes, sha256-pinned |
| Engine | ds4-native `0162e12` (peterstorm/ds4-native#3) |
| Maya server | the 1017 profile's commit `b3fa99ec` with `maya-serve.patch`; the installed copy is shared |
| Image | `ds4-native-dev:2` |

## Why 1214 drops in, and why nothing is reused

Checked on 2026-12-14 against 1017@`1bae0e10`, everything that defines the model is the same:

- `config.json` is byte-identical.
- The same 96,085 tensors, with the same dtypes and shapes.
- The same tokenizer and tokenizer config.
- The encoding's golden outputs are identical, and each release's encoder passes the other's tests.

So the engine and the Maya server run 1214 unchanged.

But **every one of the 48 shards holds new bytes**, the Engram tables included. That means every
served artifact is built again from 1214's Checkpoint, with nothing shared with 1017's files:

- the Expert store;
- the Engram layout file;
- the Engram copy;
- the Backbone.

The engine enforces this. The Expert store's header and the Engram layout file each name their
Checkpoint as `REPO@REV`, and `ds4n-serve` refuses to start when they differ.

**WARMIND-1017 does not apply here**: it is jcartu's abliteration of 1017's Backbone. WARMIND-1214,
the same edit made to 1214, does (below).

**The native path was gated before 1214 used it** (ds4-native `tools/native-gate/README.md`). Built
from a sample of 1017's Checkpoint, each native artifact was byte-identical to the 1017 artifact
built from antirez's GGUF:

| Artifact | Compared |
|---|---|
| Engram layout file | every array |
| Expert records | all 1,152 Experts of three layers |
| Engram copy | its header and 16 row windows |

The 1017 profile's Exactness results therefore carry over to this path.

## Where the files are

| Path | What |
|---|---|
| `/models/nvme2/ds41-1214/hf/` | The Checkpoint (`download-ds41-1214.sh`). After the build's prune step it keeps only what serving reads: config, index, tokenizer, the DSpark head's shards 44–46 and the Engram tables' shards 47–48. Its `.download-complete` names `REPO@REV` |
| `/models/nvme2/ds41-1214/engram.ds4n` | The Engram copy, ~203 GB. Its row reads happen on the second NVMe, so the store's drive serves only Experts |
| `/models/ds41/native-1214/experts.ds4n` | The Expert store, 289,911,341,056 bytes on the pool (the primary NVMe) |
| `/models/ds41/native-1214/backbone.safetensors` | The dense tensors at the pinned revision; its header names `REPO@REV` |
| `/models/ds41/native-1214/engram-layout.safetensors` | The Engram hashing layout, derived from `config.json` and the tokenizer |
| `/models/ds41/native-1214/warmind/backbone.safetensors` | WARMIND-1214's Backbone; its header names jcartu's `REPO@REV` |
| `/models/ds41/native-1214/.built-{layout,store,backbone,prune,engram,warmind}` | Each build step's mark: the `REPO@REV` it was done and checked for (WARMIND's for `warmind`) |
| `/models/ds41/native-1214/bin/*-0162e1208155` | The engine, `ds4n-store-build` and `ds4n-engram-copy` at the pinned commit |
| `/models/ds41/native-1214/tools-0162e1208155/` | The commit's `engram-layout` and `hf-backbone` tools |
| `/models/ds41/native-1214/serve/` | Tokenizer, server config and log |
| `/models/ds41/baseline/maya-expert-profile.bin` | 1017's Expert profile, used here as `--prior`. It sets which Experts the caches start with, so it affects speed only. 1214 has no profile of its own yet |

## Operating

```bash
cd ~/.dotfiles/scripts/inference/deepseek/ds41-1214-native

# The Checkpoint (resumable; --verify re-hashes all 66 files and writes .download-complete):
./download-ds41-1214.sh --plan | --detach | --wait | --verify

# The engine, its tools, the tokenizer and the server (needs only tokenizer.json from the Checkpoint):
./run-ds41-1214-native.sh --install

# Everything served, from the verified Checkpoint (no GPU; serving may go on beside it):
./build-ds41-1214-native.sh --plan        # each step's state and the space it needs
./build-ds41-1214-native.sh --all         # layout, store, backbone, prune, engram, warmind: what is left
./build-ds41-1214-native.sh warmind       # WARMIND-1214's Backbone alone (~10 GB), checked against DeepSeek's

./run-ds41-1214-native.sh --preflight     # every pin, every build mark, the copy checked
./run-ds41-1214-native.sh --launch        # stop the active primary first; switch-primary.sh deepseek-1214 does both
./run-ds41-1214-native.sh --stop
WEIGHTS=warmind ./run-ds41-1214-native.sh --preflight | --launch | --stop   # switch-primary.sh warmind
```

### The build's steps

Each step runs once. It is marked done only after its check passes. It refuses to start without
room for what it writes plus a 32 GiB margin, measured with `df`, never `zpool list`.

1. **layout.** ds4-native's `tools/engram-layout/run.sh` runs in its digest-pinned python
   container, with tokenizers 0.23.3, numpy 2.5.4 and sympy 1.14.0. The library versions are part
   of the result, so they are pinned.
2. **store.**
   - `ds4n-store-build --source-revision REPO@REV` repacks each Expert's released I8 codes and
     E8M0 scales into GGML MXFP4 records.
   - `--verify` then compares every record with the Checkpoint.
   - The step requires that verification to cover all 15,360 Experts (40 layers × 384), because
     `--verify` silently skips a layer whose shards are absent.
   - An interrupted build resumes into the same file.
3. **backbone.** `tools/hf-backbone` fetches the dense tensors by HTTP range requests at the pinned
   revision. The file is kept only if its header names `REPO@REV`.
4. **prune.**
   - Deletes shards 1–43 (299,290,505,560 bytes) from the Checkpoint. It refuses unless the store
     step is done.
   - After it, `download-ds41-1214.sh --verify` fails by design.
   - To rebuild the store, re-download: `--detach` fetches only what is missing.
5. **engram.** `ds4n-engram-copy` writes the copy, comparing every row as it writes, and then runs
   `--check`, the check the engine makes at each open.
6. **warmind.** WARMIND-1214's Backbone (*WARMIND-1214* below). Refuses until **backbone** is done.

### Disk

At the start of the build on 2026-12-14, the pool had 772 G free and the second NVMe 557 G.

| Point in the build | Pool (`rpool/models/ds41`) | Second NVMe (`/models/nvme2`) |
|---|---|---|
| Download finished | — | about 161 G free |
| After store and Backbone | about 472 G free (−300 G) | — |
| After the prune | — | about 460 G free (+299 G) |
| After the copy | — | about 257 G free (−203 G) |

The second NVMe still holds 1017's Store replica and Engram copy, so 1214 serves without a Store
replica (`STORE_REPLICAS` empty). A replica needs another 290 G on a drive other than the pool.

### The pipeline on the desktop (2026-12-14, one-off)

- **What runs:** `~/.local/share/ds41-1214-stage/pipeline.sh`, which calls the scripts in the
  desktop's `~/.dotfiles`.
- **How it was started:**
  `sudo systemd-run --unit ds41-1214-build --uid=… --property=SupplementaryGroups=docker …`.
  It survives logout, but not a reboot: after one, start it again the same way. Re-running it is
  safe (see each step).
- **What it does:**
  1. unless the Checkpoint is already verified, `download-ds41-1214.sh --detach` (which starts the
     download, resumes it, or attaches to it), then waits for the container `ds41-1214-dl` to exit
     0, then `download-ds41-1214.sh --verify`. A verified Checkpoint is never downloaded again: the
     prune step deletes shards on purpose;
  2. `run-ds41-1214-native.sh --install`;
  3. `build-ds41-1214-native.sh --all`;
  4. `run-ds41-1214-native.sh --preflight`.
- **Log:** `~/.local/state/ds41/ds41-1214-build.log` (`PIPELINE DONE` at the end).
- **Status:** `systemctl status ds41-1214-build`.
- **If it fails:** a failed step can be re-run by hand from where it stopped.

## WARMIND-1214 (the `warmind` primary, 2026-12-17)

[`jcartu/WARMIND-1214`](https://huggingface.co/jcartu/WARMIND-1214) (`d0b47064`, weights of 2026-12-14)
is DeepSeek's `8108c1f4` with a norm-preserving subspace abliteration of 132 dense tensors:
`attn.wo_b` and `ffn.shared_experts.w2`, weights and block scales, in layers 4-36. By its
`DERIVATIVE.json` and card, every other tensor is DeepSeek's: the routed Experts, the Engram
tables, the DSpark head, the vision tower, the embeddings and the tokenizer. Its Hub listing agrees:
of the 48 shards only 7-39, which hold layers 4-36, differ from DeepSeek's.

So, as WARMIND-1017 did, it is this profile with another Backbone. `WEIGHTS=warmind` serves 1214's
Checkpoint, Expert store, layout file and Engram copy with `NATIVE/warmind/backbone.safetensors`,
as `warmind-1214-native` from its own container (`ds41-1214-warmind-native`), so
`switch-primary.sh` knows the primary by container as for every other. It toggles with
`deepseek-1214`. ARTEX follows: `/switch warmind` points its managed profile at
`warmind-1214-native`, which is what makes WARMIND ARTEX's model with no request parameter
(the Flare DUO package, PR #77, steers per request, which ARTEX cannot send).

**The check.** 1017's `DERIVATIVE.json` listed every edited tensor's digests, which
`hf-backbone verify` checks. 1214's lists only the families and layers. The build step therefore
compares bytes instead (`verify-derivative-backbone.py`, in the engine image's python):

- the two Backbones hold the same tensors with the same dtypes, shapes and lengths;
- exactly 132 names match the edit rule (`DS41_1214_WARMIND_EDITED_RE`, pins.sh), and each differs;
- every other tensor is byte-identical to the Backbone fetched from DeepSeek's own revision.

The download is the Backbone alone, ~10 GB by range requests, like DeepSeek's. Nothing else is fetched
or built.

To serve it: `switch-primary.sh warmind` (or `/switch warmind`); it refuses to start until
`build-ds41-1214-native.sh warmind` has fetched and checked its Backbone. **Open:** no refusal or quality measurement of 1214's edit
on this engine yet; the card's (refusals 89 → 1 of 100, SQuAD 2.0 answerable 92.0 → 91.0 %) are from
its own DUO steering, not from these weights.

## Gotchas

- **The Engram shards are too large for the hub client.** Shards 47 and 48 are 101.5 GB each.
  With xet off, `huggingface_hub` refuses any file over 50 GB ("too large to be downloaded using
  the regular download method"). On 2026-12-14 the first download stopped there, with the other 64
  files complete, after five restarts. `download-ds41-1214.sh` now fetches those two with
  `fetch-ranges.py` (HTTP range requests through huggingface.co's redirect to its CDN). It runs 8
  ranges per file, flushes progress to disk every 256 MiB per range, and resumes after a restart.
  `--verify` checks their sha256 like every other file's.

- **One Checkpoint per model.** If `ds4n-serve` refuses with "the Expert store X was built from A,
  the Engram layout P derived from B", a store or layout file from another revision is in place.
  Rebuild the one that is wrong. Never mix in 1017's files: they name 1017's Checkpoint, and 1017's
  store names a bare revision, which this engine refuses anyway.
- **The 1017 profiles stay on engine `0023a8f`.** This engine refuses their store's bare revision
  (`1bae0e1…`). Rebuilding 1017's store with `ds4n-store-build` would give it the full `REPO@REV`.
- **`/models/nvme2` must be mounted.** It holds the Checkpoint, which the engine reads at every
  load (config, DSpark head, the Engram tables the copy is checked against). The launcher refuses
  without it. The 1017 profile can fall back to the pool in that case; this one cannot.
- **`ENGRAM=` serves Engram rows from shards 47–48 instead of the copy.** It is correct but slower
  on fresh long prompts (the 1017 measurement: +70 % for a 60K prefill with the copy).
