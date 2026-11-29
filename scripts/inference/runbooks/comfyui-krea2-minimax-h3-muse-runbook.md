# ComfyUI creative stack — Krea 2 + MiniMax H3 + MiniMax Music 3 + Blackfrost Qwen

Research snapshot: **2026-08-24**. Target: `desktop`, headless NixOS, Ryzen 9
9950X, 91 GiB RAM, 2× RTX PRO 6000 Blackwell 96 GiB over PCIe PHB.

## Decision

Use one Nix-managed ComfyUI service and keep the workflow native-first:

- **Blackfrost abliterated Qwen3.8-27B BF16** on physical GPU0 writes and compiles
  creative briefs into model-ready prompts.
- **ComfyUI 0.34.0** on physical GPU1 runs local Krea 2, MiniMax H3, and
  MiniMax Music 3 workflows. The UI listens only on `127.0.0.1:8188` and is
  reached through an SSH tunnel.
- **Krea 2 has separate BF16 production tiers.** Turbo remains the fast,
  post-trained 8–10-step inference model. RAW is the undistilled maximum-control
  tier: 52 steps and CFG 3.5 for text-to-image, or the Identity Edit model
  card's 20-step/CFG-3 RAW recipe. Both use the official BF16 Qwen3-VL-4B
  encoder. Turbo-specific style-reference and Krea2T-enhancer workflows remain
  Turbo rather than being mislabeled as RAW-compatible.
- **Krea 2 Turbo BF16 → FLUX.2 Klein 9B BF16** is the video-backed
  photoreal refinement profile. It preserves the active Detail Daemon, 4 MP
  handoff, color-match, sharpen, and save path while removing embedded
  credentials and the inactive face-detector branch.
- **Local H3 core nodes use the separately authorized original unpruned BF16
  reference profile; downloads remain dual-gated by license acceptance and
  territorial authorization attestation.** The current ensemble project uses
  local nodes only; hosted partner workflows remain outside its production path.
- **MiniMax Music 3 uses the official FP16 DiT, unpruned BF16 text encoder, and
  full DAV decoder.** Its separate downloader is license-gated, revision-pinned,
  checksum-verified, and installed without runtime package mutation.
- **One `creative-model-phase` command serializes Krea, H3 FL2VA, H3 REF2VA,
  and Music 3 on GPU1.** It refuses `/free` while a graph is active or pending.

This deliberately does **not** install ComfyUI-Manager or permit mutable node
installs. Core supplies the standard generation nodes. The in-repo Blackfrost Qwen adapter
and all required packs are immutable source pins: Krea 2 Identity Edit,
Krea2T Enhancer, Pixaroma, Detail Daemon, and KJNodes. The latter two provide
only the video workflow's active detail and color-match operations. Pixaroma is a broad
pack, but it is now a concrete workflow dependency rather than speculative tooling;
ComfyUI remains loopback-only and systemd-confined.

## What is declarative and what is not

| Concern | Owner | Reproducibility |
|---|---|---|
| ComfyUI runtime | `machines/desktop/comfyui.nix` | Nix flake pin |
| CUDA PyTorch | Nixpkgs `torch-bin`, `triton-bin`, `torchvision-bin`, `torchaudio-bin` | Nix flake pin; no source build |
| Core nodes and template library | ComfyUI/Nix package | Nix flake pin |
| Blackfrost Qwen prompt node | `comfyui/custom_nodes/muse_glimmer_prompt/` | immutable Nix-store path |
| Episode 24/29/30 node packs | GitHub commits in `machines/desktop/comfyui.nix` | immutable source hashes |
| Episode 24 Krea workflows | Pixaroma ZIP plus one deterministic Krea→Klein composition, installed under `/var/lib/comfyui/` | URL + exact SHA-256; 12/12 BF16/model/node/link gate |
| Krea 2 + FLUX.2 Klein 9B workflow | The AI Blueprint/Google Drive, installed under `/var/lib/comfyui/` | exact SHA-256; BF16/model/node/link/credential gate |
| Episode 29 H3 video workflows + 11 inputs | Pixaroma ZIP, installed under `/var/lib/comfyui/` | URL + exact SHA-256; deterministic BF16 adaptation; 8/8 JSON gate |
| Episode 30 workflows + six inputs | Pixaroma ZIP, installed under `/var/lib/comfyui/` | URL + exact SHA-256; 7/7 JSON gate |
| Curated creative suite | 54 workflows under six task folders: 53 official adaptations plus one pinned Krea realism derivation | pinned template package; exact file manifest + model-aware adaptation + JSON gate |
| MiniMax Music 3 workflow | Official Comfy workflow adapted to the full-quality selectors | workflow-templates commit + exact file hash + JSON/model gate |
| MiniMax H3 Singularity action candidate | Public v1.3 checkpoint plus deterministic Ref2VA graph adaptations | exact HF revisions, sizes, SHA-256 values, role-aware graph validation, and fixed-seed A/B control |
| Full Template Library | official Comfy workflow browser library | Comfy package 0.11.66 in the Nix closure |
| Krea/edit/prompt model files | `/models/comfyui/` | HF revision + exact size + SHA-256 manifest |
| FLUX.2 Klein 9B BF16, encoder, VAE, and two Krea LoRAs | `/models/comfyui/` | HF revisions/Civitai model versions + exact size + SHA-256 manifest |
| Gokay Krea 2 Realism LoRA | `/models/comfyui/loras/krea2_realism_lora.safetensors` | HF revision `32f0436...` + exact 469,288,512-byte size + SHA-256 |
| MiniMax Music 3 FP16 DiT, BF16 encoder, and DAV | `/models/comfyui/` | HF revision + exact size + SHA-256 manifest; explicit community-license gate |
| Blackfrost Qwen target + DFlash draft files | `/models/` | HF revision + exact size + SHA-256 manifest for every runtime-required artifact |
| User workflows, input, output, database | `/var/lib/comfyui/` | mutable state, mode 0700/0750 |
| Comfy account/partner credits | Comfy account | external prepaid service |
| Blackfrost Qwen bearer key | `~/.config/qwen38/api-key` | private file, never a node widget |

`comfyui.service` runs ComfyUI 0.34.0 at commit
`12d5279438bfefc058a269eae805ceab6047777f` (the `legacyComfyui` build: 0.37.0's
asset-catalog migration would discard the existing assets' manual metadata), on
the Python closure it shares with 0.37.0: frontend 1.52.7, workflow
templates 0.11.66, comfy-kitchen 0.2.35, and PyTorch 2.11.0 with CUDA 13.2
libraries. ComfyUI 0.37.0 (`73c9bad4d21e7addbe1d13bc92eee0f1431b017d`) runs only in
the separate, manually started `comfyui-qwen21` unit on :8189
(`qwen-image-2.1-bf16-krea-adaptations.md`). Music 3 native core support landed in
`efd4e951a00e85bd92e79f1d685427912b0dad5e`, which the 0.34.0 pin contains.

## Why this architecture

| Approach | Result |
|---|---|
| **Nix package + binary CUDA wheels + core nodes** | Chosen: immutable, fast to realize, no pip environment drift |
| Nix `cudaSupport=true` source build | Rejected: dry-run requires 119 local derivations including PyTorch, Triton, CUDA, NCCL, and OpenMPI |
| Docker/community ComfyUI image | Rejected: no official ComfyUI image and a second mutable supply chain |
| Python venv + ComfyUI-Manager | Rejected: mutable git/pip installs and weak rollback/reviewability |

Nixpkgs' default ComfyUI package evaluates with source-built CPU PyTorch, and its
internal Python override discards a caller's package substitutions. The workstation
module therefore retains Nixpkgs' pinned ComfyUI source but explicitly rebuilds the
wrapper environment around pinned CUDA binary wheels plus CUDA 13.2 bindings.
Nix still realizes CUDA support libraries and Python wrappers, but it does **not**
compile PyTorch or Triton from source. The module also disables NVSHMEM's
non-installed test and example targets; Nixpkgs otherwise compiles their full
all-architecture matrix despite disabling the package check phase. Finally, it
relaxes the cu130 wheel's stale `setuptools<82` metadata cap, matching Nixpkgs'
source-Torch recipe. Nixpkgs' torchaudio 2.11 binary source resolves to a CUDA
12 wheel independently of the CUDA package override, so the module pins the
same release's official cu130/cp314 wheel by SHA-256. Torch and torchaudio
import checks remain enabled.

## Legal gates

### MiniMax H3 local weights: separate authorization required

The MiniMax H3 Community License defines the EU, UK, South Korea, and US as
**Excluded Territories**. Denmark is in the EU, so the community license alone
does not authorize local use. The operator reported obtaining separate MiniMax
permission on 2026-08-21. Archive the grant with the deployment record before
activation. The downloader requires both `MINIMAX_H3_ACCEPT_LICENSE=yes` and
`MINIMAX_H3_AUTHORIZED=yes`; neither defaults open.

MiniMax's own license Q&A separately states that the **MiniMax H3 API is
available globally** because MiniMax operates moderation and compliance
controls. Hosted nodes are documented for completeness, but the current
ensemble project permits only the separately authorized local profile.

### MiniMax Music 3: community license, explicit acceptance

The original `MiniMaxAI/MiniMax-Music3` repository uses the
**MiniMax-Music3 Community License**. Do not infer Apache-2.0 from the
Comfy-Org repack repository card. Review the original license at commit
`945655064d59b98004dd70002e7eb5c8c6e11373` before downloading. The downloader
requires `MINIMAX_MUSIC3_ACCEPT_LICENSE=yes`; it never records acceptance on the
operator's behalf.

Use original lyrics and generic production descriptors. Do not request a clone
of a living artist's voice, copy protected lyrics, or represent generated vocals
as a real performer's recording. Archive the model revision, caption, lyrics,
seed, workflow, and output checksum with each accepted track.

### FLUX.2 Klein 9B: non-commercial weights

The full 9B model uses the **FLUX Non-Commercial License**, requires accepting
BFL's gated Hugging Face agreement, and is not approved here for commercial
production. The profile downloader requires
`FLUX2_KLEIN_ACCEPT_NONCOMMERCIAL_LICENSE=yes`; it never accepts the agreement
for the operator. The linked FameGrid LoRA requires creator credit, permits
commercial use of images/rented generation, and forbids derivatives or
relicensing. UltraReal's creator settings permit no-credit commercial use and
derivatives. The second gate,
`KREA2_FLUX_LORA_ACCEPT_LICENSES=yes`, records deliberate acceptance of both
Civitai model pages. This is a license reading, not legal advice.

### Krea 2 weights: usable, but not open source

Krea 2 uses the Krea 2 Community License:

- local and commercial use is permitted below **$1,000,000 USD trailing
  twelve-month company-wide revenue**;
- commercial use at or above that threshold requires an enterprise license;
- the deployment must implement reasonable content-filter measures;
- outputs are owned by the user, subject to compliance;
- acceptable-use, attribution, distribution, and AI-disclosure duties still
  apply.

For this private, loopback-only single-user deployment, manual human review
before publishing or distributing an output is the initial content-filter
control explicitly contemplated by the license. Do not expose generation to
other users without adding technical moderation, reporting, and audit controls.
This is a license reading, not legal advice.

## 1. Apply the NixOS configuration

Build the pinned configuration before switching:

```bash
cd ~/.dotfiles
sudo nixos-rebuild build --flake .#desktop
nix-store --query --references result | grep -E 'comfyui|torch' | sort
sudo nixos-rebuild switch --flake .#desktop
```

The switch installs:

- `comfyui` with CUDA-capable Nix binary wheels;
- `hf` plus `hf-xet` for pinned model downloads, including H3 and Music 3
  artifacts too large for regular Hub HTTPS;
- FFmpeg;
- `comfyui.service`, installed but intentionally not boot-started while the
  normal Qwen TP2 profile owns both GPUs;
- `/models/comfyui/{diffusion_models,text_encoders,vae,loras,...}`;
- the immutable Blackfrost Qwen, Krea edit, Krea enhancer, Pixaroma, Detail Daemon, and
  KJNodes packages via an extra-path YAML in the Nix store;
- eleven BF16-adapted Episode 24 Krea workflows—eight standard and three
  abliterated-encoder variants—under
  `/var/lib/comfyui/user/default/workflows/pixaroma-ep24-krea2-bf16/`;
- eight BF16-adapted Episode 29 H3 video workflows under
  `/var/lib/comfyui/user/default/workflows/pixaroma-ep29-h3-bf16/`;
- all seven Episode 30 workflows under
  `/var/lib/comfyui/user/default/workflows/pixaroma-ep30/`;
- one BF16 Krea 2 → FLUX.2 Klein 9B refinement workflow under
  `/var/lib/comfyui/user/default/workflows/krea2-flux2-klein9b-bf16/`;
- two BF16 Identity Edit v1.2 Turbo character workflows under
  `/var/lib/comfyui/user/default/workflows/krea2-character-sheet-bf16/`: one
  single-view plate generator and one real three-panel character-sheet builder;
- four RAW BF16 maximum-quality workflows under
  `/var/lib/comfyui/user/default/workflows/krea2-max-quality-bf16/`: undistilled
  text-to-image, single-view identity, three-panel identity, and RAW→FLUX.2
  Klein finishing;
- 21 purpose-built contest workflows under
  `/var/lib/comfyui/user/default/workflows/contest-production-bf16/`, spanning
  face locks, additions, outfits, expression and character sheets, scene plates,
  conservative Klein finishing, and T2V/FL2VA/REF2VA H3 shots;
- two image-led maximum-quality H3 production workflows—FL2VA and REF2VA kept
  in separate graphs—under
  `/var/lib/comfyui/user/default/workflows/minimax-h3-production-bf16/`;
- three role-aware MiniMax H3 Singularity action-candidate workflows under
  `/var/lib/comfyui/user/default/workflows/minimax-h3-singularity-v1.3-action-development/`;
- one full-quality MiniMax Music 3 workflow under
  `/var/lib/comfyui/user/default/workflows/minimax-music3-full-quality/`;
- the idle-queue-only `creative-model-phase` command for exclusive Krea,
  H3-FL2VA, H3-REF2VA, and Music 3 ownership of GPU1; `h3-model-phase` remains a
  compatibility adapter;
- the 11 Episode 29 and six Episode 30 sample inputs under
  `/var/lib/comfyui/input/` (one identical shared image, 16 unique files);
- 54 curated workflows under
  `/var/lib/comfyui/user/default/workflows/creative-suite/`, grouped into image,
  video, audio, 3D, enhancement, and hosted-frontier folders: 53 official
  adaptations plus one pinned BF16 Krea realism derivation.

Verify that the unit is installed, explicitly inactive, and pinned to GPU1:

```bash
systemctl cat comfyui.service
! systemctl is-active --quiet comfyui.service
systemctl show comfyui -p Environment --value | grep CUDA_VISIBLE_DEVICES=1
! ss -H -ltn 'sport = :8188' | grep -q .
```

Do not start it directly while Qwen owns both cards. Section 3 performs the
transactional profile switch. After activation, acceptance requires:

- the listener is exactly `127.0.0.1:8188`, not `0.0.0.0`;
- logs list Blackfrost Qwen, `Krea2EditModelPatch`, Krea2T Enhancer, and Pixaroma without
  import or database errors;
- `/var/lib/comfyui/user/comfyui.db` exists with no group/world access;
- exactly twelve BF16-adapted Episode 24, eight Episode 29, seven Episode 30,
  one Krea/FLUX Klein workflow, two Turbo character workflows, four RAW
  maximum-quality Krea workflows, 21 contest-production workflows, two
  maximum-quality H3 production workflows, three Singularity Development
  workflows, and one full-quality Music 3 workflow are installed;
- Torch reports CUDA and the RTX PRO 6000 when a workflow starts;
- no firewall rule exposes 8188;
- ComfyUI-Manager is absent.

## 2. Open the UI safely

ComfyUI has no production-grade authentication. Never open port 8188 on the
LAN. From the client machine:

```bash
ssh -N -L 8188:127.0.0.1:8188 desktop
```

Open <http://127.0.0.1:8188>. The browser sees a localhost secure context,
which is also required for Comfy partner-node login.

For H3 or Krea partner nodes:

1. Open **Settings → User** and log into a Comfy account.
2. Open **Settings → Credits** and add only a controlled prepaid balance.
3. Confirm a partner workflow shows its price before queuing.
4. Do not use a LAN URL; partner login is restricted to localhost/HTTPS unless
   using a Comfy API-key integration.

Comfy partner nodes do not currently accept a provider API key directly. They
use a Comfy account and credits. Inputs and references are uploaded through
Comfy to the provider and are subject to both services' policies.

## 3. Activate the creative GPU profile

The transactional activator stops known Qwen/DeepSeek containers, keeps them
available for rollback, starts Nix-managed ComfyUI, and starts Blackfrost Qwen on GPU0:

```bash
cd ~/.dotfiles
bash scripts/comfyui/activate-creative-stack.sh
```

Expected topology:

| Physical card | Process | Purpose |
|---|---|---|
| GPU0 | `qwen38-27b-blackfrost-abliterated-bf16-vllm` | prompt/script author, `:8000` |
| GPU1 | `comfyui.service` | Krea 2/local media generation |

The activator records which known inference containers were running and
whether ComfyUI was active, checks that the target GPUs were released, and
restores the complete prior profile if activation fails. It preserves an
already healthy Blackfrost Qwen container rather than replacing it.

Check:

```bash
curl -fsS http://127.0.0.1:8188/system_stats | jq .
bash scripts/inference/qwen38/switch-qwen38-backend-v2.sh status
key="$(< ~/.config/qwen38/api-key)"
curl -fsS -H "Authorization: Bearer $key" http://127.0.0.1:8000/v1/models | jq .
nvidia-smi --query-compute-apps=gpu_uuid,pid,used_memory --format=csv
```

ComfyUI itself uses little VRAM while idle, but Qwen must not remain on GPU1
when a local diffusion workflow loads. Partner-only H3 workflows do not need
local GPU inference, but preserving the same topology keeps Blackfrost Qwen prompting
available.

## 4. Install the local Krea 2 production profile

Read <https://www.krea.ai/krea-2-licensing>, then deliberately acknowledge it:

```bash
cd ~/.dotfiles
KREA2_ACCEPT_LICENSE=yes bash scripts/comfyui/download-krea2-models.sh
```

The downloader fetches only these pinned production artifacts from
`Comfy-Org/Krea-2@e5ea8b4dd7f38f348b138eb0fe29f92c0e367e96`:

- RAW and Turbo diffusion models in BF16 plus the Qwen3-VL-4B BF16 encoder;
  RAW is `krea2_raw_bf16.safetensors`, 26,283,332,608 bytes, SHA-256
  `f99bb0ff...6d03d7`; Turbo remains the fast post-trained inference model;
- Turbo INT8 ConvRot and Qwen3-VL-4B FP8 retained as pinned, inactive upstream
  comparison artifacts; no curated or Episode 30 workflow selects them;
- Qwen Image VAE;
- Krea style-reference LoRA;
- nine official Krea style LoRAs;
- Krea 2 Identity Edit v1.2 LoRA at
  `conradlocke/krea2-identity-edit@89e9e7a...`;
- outfit-transfer LoRA at
  `AliveAi/Krea-2-Edit-Outfit-Transfer@827dab8...`;
- the Episode 30 H3 prompt node's Qwen3-VL-8B Heretic FP8 encoder at
  `DreamFast/Qwen3-VL-8B-Heretic-1.3.0@28dc012...` (Apache-2.0);
- a ComfyUI single-file BF16 encoder derived from
  `huihui-ai/Huihui-Qwen3-VL-4B-Instruct-abliterated`, pinned at
  `ahmed22xa/Huihui-Qwen3-VL-4B-Instruct-abliterated-comfy@6d6fc98...`
  (Apache-2.0), 8,875,719,408 bytes, SHA-256 `03590b45...14cd2`.

The complete manifest is 106,975,809,622 bytes (106.98 GB / 99.63 GiB). Every
file has an exact expected byte count and SHA-256. Files are downloaded to a same-filesystem staging tree, verified,
and atomically renamed into `/models/comfyui`; partial or corrupt profiles do
not become the completion marker.

Re-running the script verifies the complete profile and is idempotent:

```bash
KREA2_ACCEPT_LICENSE=yes bash scripts/comfyui/download-krea2-models.sh
# KREA2_MODELS_READY: Comfy-Org/Krea-2@e5ea8b...
```

### Install the video-backed Krea 2 → FLUX.2 Klein 9B profile

The [The AI Blueprint workflow](https://www.youtube.com/watch?v=AvoZYzIH2Ss)
is pinned at 80,110 bytes, SHA-256
`2abcf72647bc690c859261644b613037dfc71cd6c2755519861d6503cf7ffff2`.
Before downloading, accept the gated BFL agreement at the pinned FLUX repository,
authenticate `hf` interactively, read both linked Civitai model pages, and place
a Civitai API token in a private file:

```bash
install -d -m 0700 ~/.config/civitai
install -m 0600 /dev/null ~/.config/civitai/token
read -rsp 'Civitai token: ' CIVITAI_TOKEN; echo
printf '%s' "$CIVITAI_TOKEN" >~/.config/civitai/token
unset CIVITAI_TOKEN

FLUX2_KLEIN_ACCEPT_NONCOMMERCIAL_LICENSE=yes \
KREA2_FLUX_LORA_ACCEPT_LICENSES=yes \
  bash scripts/comfyui/download-krea2-flux-klein-models.sh
```

The 35,332,092,548-byte (35.33 GB / 32.91 GiB) manifest contains:

- full BF16 `flux-2-klein-9b-bf16.safetensors` from
  `black-forest-labs/FLUX.2-klein-9B@92196c8...`;
- official ComfyUI full-BF16 `qwen_3_8b_bf16.safetensors` from
  `Comfy-Org/flux2-klein-9B@3f62d9d...`;
- the official Comfy FLUX.2 VAE at `Comfy-Org/flux2-dev@ab90556...`;
- UltraReal Krea 2 v2 BF16, Civitai version `3182356`;
- FameGrid Standard Krea 2 BF16, Civitai version `3154245`.

Every artifact has an exact byte count and SHA-256. Hugging Face credentials are
resolved by `hf`; the Civitai token is read from the mode-0600 file and passed
through a private curl config, never argv. Downloads resume in a same-filesystem
staging tree and publish only after full verification. The script also verifies
the standard Krea BF16 DiT, encoder, and VAE before doing network I/O.

### Install the video-backed Gokay Krea 2 Realism LoRA

The video [This Workflow Makes Krea 2 Look Scary Real](https://www.youtube.com/watch?v=38GPmAVL3lc)
and its free Gumroad description identify
`gokaygokay/Krea-2-Realism-LoRA`. This exact adapter was not previously in the
stack; UltraReal v2 and FameGrid are different realism LoRAs. Install the exact
public release after acknowledging the same Krea 2 Community License already
used by the base model:

```bash
KREA2_ACCEPT_LICENSE=yes \
  bash scripts/comfyui/download-krea2-realism-lora.sh
```

The downloader pins
`gokaygokay/Krea-2-Realism-LoRA@32f0436ac10e985134364e7555898c9f121a46ce`:

- file: `loras/krea2_realism_lora.safetensors`;
- size: 469,288,512 bytes;
- SHA-256: `6c38a7934c54a56e0f67753660a4500a094d6dce28a0ee4a0d1dc9f4975d32d2`;
- intended inference base: Krea 2 Turbo;
- recommended settings: eight steps, CFG 1/guidance 0, LoRA scale 1.0, no
  trigger word, and direct natural-language documentary prompts.

Open **User workflows → `creative-suite/image` →
`image_krea2_turbo_bf16_realism`**. The workstation derivation reuses the
qualified official full-BF16 Turbo subgraph, disables prompt expansion, enables
only this realism adapter at 1.0, saves the native Krea decode, and introduces
no custom nodes. Test a lower 0.7–0.8 strength only as a separately recorded
A/B when 1.0 overstates pores, contrast, age, or documentary grime.

The downloadable creator graph uses Raw FP8 plus a Turbo LoRA at 0.6, this
realism LoRA at 1.0, and an optional SeedVR2 comparison. We do not import that
lower-precision reconstruction: the LoRA author's own model card recommends
direct Krea 2 Turbo inference, and our merged BF16 Turbo checkpoint already
represents that target. SeedVR2 remains a separate derivative-finishing gate;
its output must never replace the native Krea master automatically. Never stack Gokay, FameGrid, and UltraReal in one run.

Krea's official guidance is nuanced: RAW is the undistilled base and Turbo is
an 8-step post-trained model that Krea recommends for routine inference. RAW is
not guaranteed to win every prompt. It is installed as a separate
maximum-control tier for deliberate A/B qualification, not as a claim that a
larger step count universally improves output. Never apply a Turbo-specific
adapter—such as `krea2_style_reference` or Krea2T Enhancer—to RAW merely because
the checkpoint loads.

## 5. Best Krea 2 nodes and workflows

### Local, private, default

Open **User workflows → `creative-suite/image`**:

1. **Krea-2: Text to Image — BF16** (`image_krea2_turbo_t2i`)
2. **Krea-2 Turbo BF16 + Gokay Realism LoRA**
   (`image_krea2_turbo_bf16_realism`)
3. **Krea-2 Style Reference — BF16**
   (`image_krea2_turbo_bf16_image_style_reference`)

These are deterministic workstation copies of official Comfy templates using
core nodes. No custom package is needed. Do not open the similarly named
upstream Template Library entries for production; they retain their original
lower-precision selectors. For the normal image workflow, select:

- `krea2_turbo_bf16.safetensors`;
- `qwen3vl_4b_bf16.safetensors`;
- `qwen_image_vae.safetensors`;
- 8 steps;
- 1K for iteration, then 2.0 megapixels for the selected final.

The BF16 style-reference copy uses the same full-precision DiT and encoder plus:

- `qwen_image_vae.safetensors`;
- `krea2_style_reference.safetensors`.

Nix rewrites both exposed widgets and internal loader metadata. The redundant
official INT8 T2I graph is not installed in the curated user-workflow inventory.

Krea's local prompting rules are simple: natural language, faithful detail,
long prompts when useful, and exact visible text in double quotes. The Blackfrost Qwen
node embeds Krea's official expansion contract.

### Krea maximum-quality tier

Open **User workflows → `krea2-max-quality-bf16`**. This folder keeps slow,
undistilled workflows separate from Turbo iteration:

1. `01 Krea 2 RAW BF16 - Maximum Quality Text to Image` — official RAW BF16,
   Euler/simple, 52 steps, CFG 3.5;
2. `02 Krea 2 RAW BF16 - Maximum Quality Single-View Identity` — full-rank
   Identity Edit v1.2, RAW BF16, Euler/simple, 20 steps, CFG 3, neutral
   `ref_boost=1`, and 1024-pixel identity grounding;
3. `03 Krea 2 RAW BF16 - Maximum Quality Three-Panel Identity` — the same
   evidence-backed RAW Identity recipe with an independent 1536×768 target;
4. `04 Krea 2 RAW BF16 to FLUX.2 Klein 9B BF16 - Maximum Quality` — a 52-step
   RAW first pass followed by full-BF16 Klein finishing. Both optional Krea
   realism LoRAs are bypassed so an unqualified Turbo/RAW LoRA mix cannot
   silently define the result.

RAW identity workflows remove `ComfyUI-Krea2T-Enhancer`: that wrapper is for
Krea 2 Turbo. The negative conditioning uses the same approved reference because
RAW runs CFG above 1. Source references still enter only semantic and appearance
token paths; the independent empty latent initializes output pixels.

Not every operation has a legitimate RAW counterpart. The official
`krea2_style_reference` LoRA declares Krea 2 Turbo as its base and was trained
with the Turbo adapter, so the BF16 Turbo style-reference workflow remains the
highest compatible local profile. Episode 24 also retains its pinned
Turbo-specific enhancer topology. Existing H3 production workflows already use
unpruned BF16 models at 50 steps, Blackfrost Qwen already uses full BF16, and FLUX.2 Klein
already uses its full BF16 9B checkpoint.

Treat RAW and Turbo as an A/B, not a numeric leaderboard. Krea officially
recommends Turbo for normal inference; RAW offers undistilled diversity and
control but costs roughly 5–6× more sampling than Turbo. Compare fixed
prompt/seed outputs and retain the result that actually preserves identity,
composition, and detail better.

### Contest production pack — prompt-skill handoff to local BF16 graphs

Open **User workflows → `contest-production-bf16`**. This is the guided local
production surface for prompts authored in Pi with the character-builder,
banana-pro-director, cinema-director, story-bible, and Blackfrost Qwen context. Those
external Markdown skills remain operator-loaded reference material; they are
not copied into the Nix closure, executed by ComfyUI, or trusted as code.

The workflow pack preserves the skills' useful artifact order while translating
cloud-product names to models actually installed here:

- Nano Banana/Soul/GPT image stages become Krea 2 Turbo preview or RAW production
  stages. This is a local functional equivalent, not a claim of model parity.
- Seedance video stages become maximum-quality MiniMax H3 T2V, FL2VA, or REF2VA
  shots. H3 has different reference and motion behavior; prompts still require
  operator review.
- A story bible feeds Blackfrost Qwen and the pasted prompt. It has no separate graph because
  canon is text context, not a diffusion operation.
- Voice descriptions and sound beds can guide H3 native audio. Exact voice cloning
  is not provided by this pack. Use the separately pinned Episode 29 speech/singing
  audio-sync workflows only with consented audio and after qualification.
- Image finishing is available through full-BF16 Klein and the separately qualified
  still-image upscaler profile. There is no declared BF16 video upscaler; the curated
  SeedVR2 INT8 video utility is not silently promoted into this production tier.

The 21 workflows are ordered as a production path:

| Range | Purpose | Important default |
|---|---|---|
| `01`–`02` | Text-only canonical face lock | Turbo 8/1 preview; RAW 52/3.5 production; 768×1024 |
| `03`–`04` | Permanent addition and canonical re-lock | Dual-channel identity; `ref_boost=1`; 1024 grounding; 768×1024 |
| `05`–`06` | Full-look outfit plate from an approved face lock | Turbo or RAW Identity Edit; independent 768×1344 target |
| `07` | Two-image outfit transfer | Turbo-trained outfit adapter; Picture 1 character, Picture 2 outfit |
| `08` | Three-expression identity set | One RAW image and sampler; three chest-up cells |
| `09` | Headless three-panel working sheet | RAW; headless front, strict rear, tight face; 1536×768 |
| `10` | Optional six-panel sheet | RAW 1536×1024; explicitly reduced per-cell identity detail |
| `11` | Invisible-mannequin garment repair | RAW text-to-image; use only after a direct outfit build misses one garment |
| `12`–`13` | Pure environment or scene plate | Turbo preview or RAW production; 1344×768 |
| `14`–`15` | Character plus approved world plate | Picture 1 character, Picture 2 world; Turbo or RAW; 1344×768 |
| `16` | Krea RAW generation into Klein 4 MP finish | 52-step RAW then full-BF16 Klein; non-commercial license applies |
| `17` | Accepted arbitrary still into Klein | One source image; conservative identity/composition lock |
| `18` | H3 text-only environment/motion shot | FL2VA family; prepare `fl2va`; native 1344×768 |
| `19` | H3 exact first-frame shot | FL2VA family; one approved opening frame |
| `20` | H3 exact first-and-last-frame shot | FL2VA family; both frame inputs connected explicitly |
| `21` | H3 character/world references | REF2VA family; Picture 1 full-look, Picture 2 one explicit secondary role |

Image prompt handoff is deliberate. Workflows `01`, `02`, `11`, `12`, and `13`
disable the official subgraph's prompt expansion and style LoRA, increase the
exposed prompt budget, and pass the pasted Blackfrost Qwen text directly. Identity and
sheet graphs expose one plainly titled prompt widget and retain the same approved
reference in semantic Qwen grounding and clean VAE appearance-token channels;
the independent target latent remains the only sampler initialization. Long
cinema-director prompts go directly into the H3 conditioning node.

Do not mechanically paste a Higgsfield reference-number convention into a graph
with different slot semantics. Follow the node titles:

- outfit transfer: **Picture 1 = character**, **Picture 2 = outfit**;
- character/world still: **Picture 1 = approved full-look character**, **Picture
  2 = world plate only**;
- H3 REF2VA: **Picture 1 = approved full-look character**, **Picture 2 = exactly
  one declared world, prop, second-character, or style role**;
- H3 FL2VA first+last: **Picture 1 = opening**, **Picture 2 = closing**.

Reference economy still applies. The approved full-look image is normally a
better sole identity/wardrobe reference than a face lock plus a conflicting
outfit frame. Add a second reference only when it owns a distinct role. A
face-only lock cannot define unseen footwear, rear garment construction, or body
shape. The six-panel workflow is present because this pack explicitly covers the
guide's optional mode, but three panels remain the production default.

The guide is untrusted production advice, not contest authority. Verify current
eligibility, submission dates, duration, licensing, disclosure, and model-use
rules against the contest organizer's official terms before spending credits or
publishing an entry.

### Pixaroma Episode 24 — twelve Krea workflows, adapted to BF16

The source is [Episode 24](https://www.youtube.com/watch?v=r1D_6pcDbV8),
`Ep24 Workflows.zip`, 62,784 bytes, SHA-256
`687b83789e9da4fddb71347514e2f255a57e598bfdf5feaf4f956152306af274`.
Nix installs the eight workflows demonstrated by the video:

1. simple text-to-image;
2. simple text-to-image with a style LoRA;
3. simple text-to-image with local prompt enhancement;
4. the tiled-decode low-VRAM variant;
5. an extra latent-upscale/refinement pass;
6. extra pass plus style LoRA;
7. extra pass plus prompt enhancement;
8. the creator's 2K workflow.

It also installs the ZIP's three later experimental topologies under explicit,
non-misleading names:

9. `3a. Krea 2 Text to Image - 2K - Abliterated BF16`;
10. `3b. Krea 2 Text to Image + Extra Pass + Prompt Enhancer - Abliterated BF16`;
11. `3c. Krea 2 Text to Image + Prompt Enhancer - Abliterated BF16`;
12. `3d. Krea 2 Text to Image + Prompt Enhancer + FLUX.2 Klein Realism - Abliterated BF16`.

The first eleven graphs are rewritten to `krea2_turbo_bf16.safetensors`, the
expected standard or abliterated BF16 4B encoder, and
`qwen_image_vae.safetensors`. The initial
sampler remains the video's 8-step, CFG-1, `er_sde`/`simple` baseline. Extra-pass
and 2K graphs retain the 1.5× latent upscale followed by four Euler steps at
0.4 denoise. The low-VRAM graph retains tiled VAE decode, but it is a diagnostic
fallback on this 96 GiB card rather than the normal path.

The two LoRA graphs originally use `Power Lora Loader (rgthree)`. The adapter
replaces that node with ComfyUI core's `LoraLoaderModelOnly`, reconnects the
encoder directly, and selects the already pinned flat-path Krea style LoRAs.
This preserves model conditioning while avoiding another broad custom-node
package. Prompt-enhancer graphs retain core `TextGenerate`; Blackfrost Qwen remains the
preferred external prompt author when GPU memory or prompt quality matters.

The three source files use an unpinned FP8 encoder and advertise an alternate
third-party VAE. The workstation copies instead use
`huihui_qwen3vl_4b_abliterated_bf16.safetensors` and the official
`qwen_image_vae.safetensors`. The BF16 encoder is a single-file ComfyUI package
of `huihui-ai/Huihui-Qwen3-VL-4B-Instruct-abliterated`; its repository revision,
byte count, and SHA-256 are immutable downloader inputs. The standard eight
workflows remain the quality baseline. The three source variants are
lower-refusal experiments, not a guarantee about Krea output behavior.

The twelfth graph is a deterministic composition of `3c` and the pinned
FLUX.2 Klein refinement stage. It deliberately uses **two separate prompt
encoders**: full-BF16 Qwen3-VL-8B Heretic feeds only `TextGenerate`, while the
abliterated BF16 Qwen3-VL-4B remains the sole input to `CLIPTextEncode` and Krea
conditioning. Krea requires twelve 2560-wide hidden-layer outputs; Qwen3-VL-8B
produces 4096-wide conditioning and is architecturally incompatible with that
input even when `CLIPLoader` says `krea2`. The Krea decode then enters a
four-megapixel, content-locked FLUX.2 Klein 9B BF16 reference-latent pass,
followed by color matching, conservative sharpening, preview, and save.

Build-time checks require all twelve JSON files, exact BF16 loaders, valid graph
links, isolated 8B prompt authorship, the required 4B Krea conditioning path,
known node types, the original sampler counts, and no INT8/FP8, rgthree, mutable
model links, misleading source labels, or alternate VAE references.

### The AI Blueprint — Krea 2 + FLUX.2 Klein 9B photoreal refinement

Open **User workflows → `krea2-flux2-klein9b-bf16` → Krea 2 Turbo BF16 +
FLUX.2 Klein 9B BF16 - Detail Daemon**. The workstation adapter retains the
published active topology:

1. Krea 2 Turbo BF16 generation with FameGrid Standard active at 0.9;
2. Detail Daemon refinement using `er_sde`, beta scheduling, and CFG 1;
3. decode and scale to four megapixels;
4. FLUX.2 Klein 9B BF16 reference-latent refinement with the fixed prompt
   `Upscale the image in high definition, restore realistic skin texture,
   remove plastic looking skin, keep the entire image content unchanged.`;
5. KJNodes color match at 0.8, core sharpen, preview, and persistent save.

UltraReal v2 is retained as the published mutually selectable LoRA at weight
0.8; it is bypassed by default while FameGrid is active. Test one LoRA at a
time. The adapter replaces the source's FP8 Krea encoder with BF16, gives every
FLUX component an explicit BF16 selector, copies the source prompt into the
core Krea encoder, and enables final `SaveImage`.

The source graph carried an rgthree comparison widget containing a saved bearer
URL, stale mutable model links, and a disabled FaceDetailer/SAM/YOLO branch.
Those are removed at build time. Existing core previews preserve before/after
inspection without rgthree. The inactive face branch can be qualified later as
a separate profile; silently installing mutable detector dependencies is not
part of this reference workflow. Build gates require exact nodes and loaders,
valid graph links, no FP8/INT8 selectors, no credential material, and no mutable
model URLs.

This pipeline is intended for final stills, not cheap iteration: it loads Krea,
then full BF16 FLUX Klein plus a 16.38 GB encoder and works at four megapixels.
Queue one job on GPU1, keep H3 idle, and record peak RAM/VRAM on the first run.
Do not use the FLUX output commercially unless a different license authorizes it.

### Style-preserving single-view character derivation

Open **User workflows → `krea2-character-sheet-bf16` → Krea 2 Single-View
Character + Optional Realism and FLUX.2 Klein 9B BF16**. The graph derives one
new camera angle or pose from one canonical subject image. A “character sheet”
is the folder of accepted single-view outputs; assemble a contact sheet only
afterward.

The safe default path is:

1. full-rank Krea 2 Identity Edit v1.2 at LoRA strength 1.0 and the neutral
   identity baseline `ref_boost=1`;
2. source preprocessing and output canvas both fixed to 1:1 at 1024×1024;
3. the sampler's empty target latent also connected to the model patch;
4. FameGrid and UltraReal both bypassed so illustrations, creatures, and 3D
   characters retain their original medium;
5. a 10-step, CFG-1, `er_sde`/`simple` Krea pass wrapped by Detail Daemon;
6. `PRIMARY OUTPUT — clean Krea single view` saved with the
   `CharacterSheet_Krea2_SingleView` prefix.

These defaults correct three independently observed failure modes. A 1:1 source
fitted into a 16:9 output caused source-panel outpainting on both sides. The old
`ref_boost=0` experiment freed large pose changes for a stylized creature but
also disabled reference-attention strength enough to cause unacceptable human
face drift. Neutral `ref_boost=1` is therefore the identity-first production
default. Active realism and the old human-specific FLUX prompt could convert a
stylized creature into a person or change its medium.

Keep the output ratio equal to the source preprocessing ratio. If another ratio
is required, change both together; changing only the output canvas reintroduces
source-panel outpainting. Start at `ref_boost=1`; raise it toward 2 only when
likeness still drifts, or lower it toward 0 only when a major pose change is
blocked and the resulting identity remains acceptable. The QA comparison node
deliberately displays source and result together but is never connected to
either saved output.

The prompt should request one concrete view without using “character sheet,”
“turnaround,” “triptych,” or similar layout language. For example:

```text
Generate exactly one new full-body left-facing side profile of the same subject,
with the face and body viewed from the side. Preserve identity, species, anatomy,
facial design, proportions, clothing, accessories, colors, and the original
visual medium. Replace the original pose, camera angle, framing, and background
with one centered subject on a plain neutral studio background. No front view,
three-quarter view, additional subjects, duplicate views, panels, triptych,
contact sheet, inset, frame, poster, or displayed source image.
```

FLUX.2 Klein remains available only as an optional finishing experiment. Its
Preview and Save nodes are muted by default because qualification showed that
it can alter framing even with a preservation prompt. To test it, enable both
muted FLUX output nodes, inspect against the accepted Krea output, and reject any
crop or identity/style drift. To test photorealism, enable exactly one realism
LoRA; both realism LoRAs bypassed is the style-preserving baseline. The build
rejects malformed links, mismatched defaults, active optional stages,
non-BF16 selectors, stale URLs, embedded credentials, rgthree,
FaceDetailer/SAM/YOLO, and video-helper metadata.

Identity Edit and Outfit Transfer use Pixaroma's custom LoRA loader, which
persists its selection twice: as `properties.loraLoaderState` and as the visible
widget state. Every Nix-generated workflow now derives both fields from one
canonical state and uses Linux `/` separators such as
`krea2/krea2_identity_edit_v1_2.safetensors`. A red LoRA row means the browser
still has an older graph in memory; close and reopen the workflow from **User
workflows**. Do not manually reselect the model. The Episode 30, character-sheet,
RAW, and contest derivations fail their build if these two states diverge or a
Windows `\` separator returns.

### Actual three-panel character sheet

Open **User workflows → `krea2-character-sheet-bf16` → Krea 2 Three-Panel
Character Sheet BF16** only after approving a complete full-look render. This is
the actual sheet workflow; the single-view graph above produces source plates.

The graph follows a one-prompt, one-image Mode-4 grammar in one native Krea
pass:

1. **LEFT:** complete full-body front view;
2. **CENTER:** strict full-body rear view with the face completely hidden;
3. **RIGHT:** magnified front-facing chest-up identity plate.

The approved reference feeds both identity channels required by Identity Edit
v1.2: Qwen image-grounded encoding supplies semantic identity and a clean
VAE-encoded reference supplies appearance tokens to `Krea2EditModelPatch`. The
same reference also grounds the CFG-1 unconditional branch. These are reference
tokens, not output pixels. A separate empty 1536×768 target latent is the only
sampler initialization, so the source image is never composited into the sheet.

One Krea sampler generates the complete three-panel frame at 1536×768 and
`SaveImage` writes it with prefix `CharacterSheet_Krea2_3Panel`. Human
qualification exposed and corrected the former blank-reference defect: neutral
`ref_boost=1` plus 1024-pixel grounding preserved the supplied face much more
closely while still producing front, strict rear, and close-up panels without an
embedded source image. Boost 2 was similar; boost 4 began changing the requested
face angle, so 1 remains the default.

All panels default to a flat 18% neutral-gray field, even shadowless lighting,
no cast/contact shadow, and no text or labels. Both realism LoRAs remain bypassed
and `ref_boost=1` is the identity-first baseline. A face-only photo supplies no
evidence for unseen body shape, footwear, or rear wardrobe, so those details
must be inferred; use an approved full-look image when those details must match.
Edit the one visible three-panel prompt when a project needs a headless outfit
plate, side profiles, an expression panel, or another layout; keep all panel
roles explicit in that single prompt.

The default layout is intentionally three panels rather than six: each plate
retains enough pixel budget for identity and garment detail. A six-panel variant
should be a separate explicit workflow because doubling the cell count halves
the useful per-panel resolution.

### Pixaroma Episode 30 — complete imported bundle

The source is [Episode 30](https://www.youtube.com/watch?v=rGVf3m19yM8),
`Ep30 Workflows.zip`, 5,823,896 bytes, SHA-256
`46fcbc0e630f5a4ee028bdd841d04f26ca97ca538c3c33d2923159d9b1f59799`.
Nix installs all seven workflows and six included example images on every
ComfyUI start:

1. `Krea 2 + Edit Lora`
2. `Krea 2 + Edit Lora - Custom Ratio`
3. `Krea 2 + Edit Lora - Character and Background`
4. `Krea 2 + One Image Outfit Lora`
5. `Krea 2 + Outfit Transfer 2`
6. `Minimax H3 Text 2 Video Prompt Generator`
7. `Minimax H3 First Frame 2 Video Prompt Generator`

The deployment normalizes three stale saved selectors without changing graph
topology: nested Krea diffusion paths become this workstation's flat BF16 path,
the Krea editor uses the pinned Qwen3-VL-4B BF16 encoder, and the archive's
nonexistent `OutfitRock (1).jpeg` becomes its actual `OutfitRock.jpeg`.
Operator-facing notes are normalized too: lower-precision Krea references become
the BF16 artifacts in our verified manifest, the alternate Heretic INT8 link
becomes the pinned FP8 prompt-only artifact, and every Krea, Identity Edit,
Outfit Transfer, and Heretic model link resolves an exact revision rather than
mutable `main`.

The transcript establishes that this is **not an official Krea edit model**. It
combines Krea 2 Turbo, an edit LoRA, `Krea2EditGroundedEncode`,
`Krea2EditModelPatch`, and the Krea2T enhancer. Baseline settings are LoRA 1.0,
10 steps, CFG 1, `er_sde`/`simple`, and one-megapixel images snapped to multiples
of 16. `ref_boost` is the preservation dial: 0 creates a variation, 1–4 is the
useful identity range, and 10 can over-constrain limbs and requested changes.
Use up to 2 MP only after a 1 MP result works; the video measured roughly
16–17 seconds at 1 MP and 46 seconds at 2 MP on its host.

The edit suite covers same-ratio instruction edits, custom portrait/landscape
output, character-plus-background composition, one-reference outfit generation,
and two-reference try-on. For outfit photos, crop away the original wearer's
head/body when possible; the transcript shows two visible people confuse the
LoRA. The exact Krea nodes are pinned to Identity Edit v1.2.5, enhancer commit
`a01434a` (the upstream seven-argument ComfyUI diffusion-wrapper ABI fix), and
Pixaroma `c1aaee4`; no Manager update is allowed.

The two H3 workflows use Pixaroma's local Qwen3-VL-8B prompt generator. The
transcript reports that its 4B experiment missed instructions, while 8B was more
reliable; it switches among text, first-frame, and first+last-frame formulas and
scales action count to duration. Enable its `release_model` setting before a
larger downstream workflow. Blackfrost abliterated Qwen3.8-27B remains the preferred prompt author
for quality and reference mode, while these two workflows preserve the video's
self-contained ComfyUI option.

### Pixaroma Episode 29 — selected H3 video workflows, adapted to BF16

The source is [Episode 29](https://www.youtube.com/watch?v=267y00jaOUc),
`Ep29 Workflows.zip`, 9,540,206 bytes, SHA-256
`0d5d16a1893f4bdcdd30428e59a09f8f952bbb4603a7379ae972cb4f071959b3`.
Nix selects eight video-generation graphs and all 11 sample inputs:

1. text-to-video;
2. first-frame image-to-video;
3. first+last-frame image-to-video;
4. last-frame-only image-to-video;
5. two-image reference-to-video;
6. three-image reference-to-video;
7. reference image + synchronized singing audio;
8. reference image + synchronized speech audio.

The build transforms the imported JSON deterministically: practical pruned INT8
FL2VA/REF2VA selectors become the separately authorized unpruned BF16 files,
the NVFP4-AWQ encoder becomes BF16 Qwen3-VL-32B, every sampler becomes the
50-step/CFG-1 maximum-quality baseline, mutable model-download notes are
replaced by the workstation profile contract, and no Turbo LoRA is added. Each
graph still contains exactly one DiT family. The archive's low-VRAM graph is
excluded because it adds `ComfyUI_LayerStyle`, targets 8 GB cards, and trades
quality for offload behavior we do not need. Its H3 text-to-image and image-edit
graphs are also excluded because the video itself finds them slower and worse
than Krea 2 for those jobs.

Episode 29's useful additions over the official local templates are explicit
first+last and last-only graphs, ready-made two/three-reference graphs, and
Pixaroma's H3 audio-latent synchronization for speech and singing. Blackfrost Qwen replaces
the video's hosted custom ChatGPT prompt step. Do not rely on the video's
speculation that personal use bypasses excluded territories; this deployment's
separate H3 authorization remains mandatory.

Retain the video's sound operational advice: dimensions stay divisible by 32,
clips stay at or below 15 seconds, and dynamic VRAM remains enabled (the service
does not pass `--disable-dynamic-vram`). Do not adopt Easy Cache because the
video's own testers observed worse output. Sage Attention is not added from the
video's mutable Windows add-on: the CUDA 13.2 Nix runtime must first get an
immutable compatible pin and an A/B quality, peak-VRAM, and throughput benchmark.

### MiniMax H3 Director — local Development

Nix pins `AIMixer/ComfyUI_MiniMaxH3_Director` at
`bdefc5f8037aad286ff1aa3d908dfb3cf13b080b` (Apache-2.0) and installs the
hardened node as `ComfyUI_MiniMaxH3_Director`. The local hardening changes every
Director cache/model deserialization to `weights_only=True`; prompt-service API
keys are read only from the private server-side file named by
`MINIMAX_H3_DIRECTOR_LLM_API_KEY_FILE` and are cleared from workflow widget
state.

The integrated prompt enhancer defaults to the local OpenAI-compatible Qwen3.8
service at `http://127.0.0.1:8000/v1`. Author or enhance the prompt before
switching GPU ownership to H3, then preserve the expanded text in the shot
package. Ollama, OpenAI-compatible, and Zhipu/cloud endpoint choices remain
available for deliberate future use, but no cloud credential is embedded in a
graph. Changing providers requires changing the private server-side credential
file and remains an explicit operator action.

Open **User workflows → `minimax-h3-director-local-development`**:

1. `01 MiniMax H3 Director REF2VA - BF16 Full Quality Development` — unpruned
   BF16 Ref2VA, BF16 Qwen3-VL-32B, 1344×768, 243 frames, 50-step
   `res_multistep`/`beta`, shifts 12/3.
2. `02 MiniMax H3 Director REF2VA - Qualified Turbo 4-Step Development` — the
   already qualified task-matched Ref2VA adapter
   `minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors`, strength 1.0,
   960×544, 243 frames, four Euler/simple steps, shifts 12/3, and reference
   resize `match`.

The Turbo visual result from RHEA’s Hush timing shot was user-affirmed as great.
That same batch’s robotic dialogue performance was rejected separately; visual
Turbo qualification does not qualify the voice performance or H3 native audio.
Never substitute FL2VA Turbo adapters into Ref2VA. Director histories and cached
segments are Development evidence, not Production Authorities. Preserve the
queued graph/request/history, and remux checksum-authoritative dialogue after
all visual generation and finishing.

The seven checksum-identical SweetValberry graphs remain in the separate
`minimax-h3-sweetvalberry-research-only` folder. Their hosted MiniMax-M3/Mie
connector and Windows paths are preserved rather than silently rewritten. They
are known non-runnable research fixtures: live queueing reproduced a missing
`class_type` rejection at Mie rich-text node 139, with additional absent
Crystools, rgthree, SolAttn, Spectrum, legacy primitive, and Video Helper Suite
classes behind it.

Use the separate manual-install folder
`minimax-h3-sweetvalberry-local-bf16` for executable private Development
adaptations. Its seven graphs route around hosted prompt enhancement, select the
installed unpruned BF16 model closure, bypass unqualified acceleration patches,
replace legacy primitives, use core `CreateVideo`/`SaveVideo`, and compile in
live ComfyUI with no missing class types. Because the Google Drive graphs have no
explicit workflow license, the adaptations are built from the private local
source by `tools/adapt-sweetvalberry-h3-workflows.ts` in the AFTERSIGNAL
repository rather than entering the declarative dotfiles closure. Director plus
local Qwen3.8 remains the supported local prompt-author path.

### MiniMax H3 Turbo-LoRA prompt and frame qualification

Nix pins `ModelTC/Minimax-H3-Turbo` at
`a7e148b8dc7db8ad976966060dcc022adf11fc8d` (Apache-2.0), adapts its native
ComfyUI graphs to the workstation's unpruned BF16 task-family checkpoints and
BF16 Qwen3-VL encoder, and installs six Development graphs under **User
workflows → `minimax-h3-turbo-lora-qualification`**:

1. `00 ... Prompt Only Mechanics Test` — FL2VA-family T2VA with both frame
   inputs disconnected; eight Euler/simple steps, shifts 12/3, 864×480.
2. `01 ... FL2VA Turbo 4-Step 768p ...` — first/last-frame test using the
   matching 768p adapter at strength 1.0, four Euler/simple steps, and its
   task-specific shifts **6/3** at 1344×768.
3. `02 ... FL2VA Turbo 8-Step ...` — first/last-frame quality comparison at
   strength 1.0, eight Euler/simple steps, shifts 12/3, 864×480.
4. `03 ... REF2VA Turbo 4-Step ...` — the qualified appearance-reference
   control at strength 1.0, four Euler/simple steps, shifts 12/3, 960×544,
   and reference resize `match`.
5. `04 ... FL2VA PDD Acc 8-Step ...` — prompt-only qualification using the
   official Alibaba PAI FL2VA acceleration file, dedicated PDD loader, Euler,
   CFG 1, trained sigma boundaries, shifts 12/3, and 960×544.
6. `05 ... REF2VA PDD Acc 8-Step ...` — the matching Ref2VA PDD profile with
   one appearance reference and otherwise identical sampling constraints.

#### PDD Acceleration 8-Step

PDD checkpoints are **not ordinary LoRAs**. Each file combines a rank-64 trunk
adapter with a parallel-decoding final-layer head bank and a trained 32-interval
sigma grid. Loading one through `LoraLoaderModelOnly` silently drops the head
bank and does not reproduce PDD. Nix therefore pins the Apache-2.0 dedicated
`ComfyUI-MiniMax-H3-PDD-Acc` loader at
`311a65dd53832d8a5f8177a9d5fb923c09e35a90`, runs its torch regression suite,
and keeps the files in `/models/comfyui/pdd_acc`.

Install both official task-family files after the existing H3 legal gates:

```bash
MINIMAX_H3_ACCEPT_LICENSE=yes MINIMAX_H3_AUTHORIZED=yes \
  bash scripts/comfyui/download-minimax-h3-pdd-models.sh
```

The downloader pins `alibaba-pai/MiniMax-H3-Acc-LoRAs` revision
`335001fb9e5455d68a0caa18ec2e319072150328`. FL2VA and Ref2VA are each
1,372,450,680 bytes and checksum-distinct. Pairing is enforced by both workflow
contract and the loader's trunk fingerprint guard.

The required recipe is exact: `MiniMaxH3PDDAccApply`, NFE 8, LoRA/head strengths
1.0/1.0, `on_off_grid=error`, Euler, CFG 1, shifts 12/3, and the Apply node's
`SIGMAS` output wired directly into `SamplerCustomAdvanced`. Do not add a
`BasicScheduler`, Turbo adapter, second distill, EasyCache, or block cache.

Start with workflow `00` and anonymous subjects. One prompt should contain one
continuous 3–5 second shot, one causal physical beat, a static medium-close
camera, and chronological opening geometry → load → path → contact → reaction →
settle. Use four fixed seeds before changing wording. Do not introduce AEGIS,
identity references, camera motion, or cuts until generic mechanics pass.

The zero-reference graph is not zero-reference Ref2VA and is not a dedicated
T2VA checkpoint. The six graphs are qualification tools, not Production
profiles. Preserve compiled requests and histories externally; their Nix
installation never promotes an output.

### MiniMax H3 Singularity v1.3 action candidate

The source video is [MiniMax H3 Singularity vs Official: Fight Test + Updated
Workflow](https://www.youtube.com/watch?v=dTYyI5TbmdM). Its transcript reaches a
clear but bounded conclusion: with the same seed and graph, the tested
Singularity checkpoint produced sharper texture, better distant faces and
reflections, stronger fast combat, and more convincing impact than the official
INT8 Ref2VA checkpoint. The author calls it the best action/fight H3 model they
had tested and replaced their old checkpoint. A four-step single-sampler run
retained strong action but showed mild noise; adding a second sampler and
upscale looked almost as good as eight steps. **A same-seed comparison is
evidence, not a universal model ranking**: the video does not qualify our exact
hardware, BF16 official baseline, prompts, or reference corpus.

The useful workflow practices are broader than the checkpoint:

- use the full 34,004,507,622-byte v1.3 INT8 checkpoint on this 96 GiB card,
  rather than the smaller pruned alternatives intended for constrained VRAM;
- use role-separated references instead of one crowded sheet: a complete
  full-look, face/hair detail, hand/grip detail, and hero prop;
- state each reference's role in `subject_definitions` and
  `retention_analysis`; none is automatically a first frame;
- describe one causal action beat as setup → trigger → acceleration/path → one
  contact or near-contact → visible reaction → recovery;
- bind one concrete camera move and physical/VFX consequences to that action;
- compare fixed prompt, references, dimensions, seed, sampler, shifts, and LoRA
  before changing creative variables.

Install the already documented base H3 BF16 profile first; it supplies the
shared BF16 Qwen3-VL-32B encoder, VAEs, official control, and four-step Ref2V
LoRA. Then install the Singularity checkpoint and eight-step Ref2V LoRA:

```bash
MINIMAX_H3_ACCEPT_LICENSE=yes MINIMAX_H3_AUTHORIZED=yes \
  download-minimax-h3-singularity-models
```

The downloader pins:

- `WarmBloodAban/Minimax-h3_Singularity@af671d9214a6e41ab8c2f43e9f871ea56246115f`,
  `Minimax-h3_Singularity_ref2va_v1.3_int8.safetensors`, renamed locally to
  `minimax_h3_singularity_ref2va_v1.3_int8.safetensors`, 34,004,507,622 bytes,
  SHA-256 `551915097b8727537a82f3a2c5acec965165ec84e780b3e9a5f28ce867fddf08`;
- `lightx2v/Minimax-h3-Turbo@3ec17a324ced54151364f24f8b5fb6bf7e26414f`,
  the task-matched 768p Ref2V eight-step ComfyUI BF16 LoRA, 1,956,193,000
  bytes, SHA-256
  `6a56f41ab4229c9dd845b9501bbd475ee57e112d846cf2e819d534a1ae928c5a`.

The fine-tune repository labels itself Apache-2.0, but it derives from MiniMax
H3. The downloader therefore does not infer broader rights: the existing
MiniMax community-license acceptance and separate territorial-authorization
gates remain mandatory.

Open **User workflows →
`minimax-h3-singularity-v1.3-action-development`**:

1. `00 ... Singularity ... 8-Step - Action Quality` — primary quality candidate,
   Euler/simple, shifts 12/3, native 1344×768, ten seconds, fixed seed;
2. `01 ... Singularity ... 4-Step - Fast Iterate` — same role-aware graph at
   the already qualified 960×544 Ref2VA fast-profile resolution with the
   existing task-matched four-step LoRA; expect and inspect the mild noise
   reported by the transcript;
3. `02 ... Official BF16 ... 8-Step - Fixed-Seed A-B Control` — same prompt,
   references, dimensions, seed, scheduler, shifts, and eight-step LoRA; only
   the diffusion checkpoint changes.

Before queueing any of them:

```bash
creative-model-phase prepare h3-ref2va
```

Start with `00`, replace every placeholder, and keep one physical beat. Run
`02` unchanged for the A/B. Use `01` only after the quality graph establishes
what the shot should look like. Preserve graph, prompt, ordered references,
seed, runtime, output, and model hashes; inspect identity, anatomy, grip, prop
topology, contact, motion smear, lighting, and audio frame-by-frame.

Two video details are deliberately **not** adopted. The community Ref2VA
motion-enhancer repository says to disable the vanilla LightX2V LoRA, so the
workstation never stacks those incompatible accelerators. The Patreon
attachment names an LBH latent-upscale path, but that learned latent upscaler's
code has no declared license and remains excluded from live workflows. Use the
separate `minimax-h3-upscaler-local-safe` finishing profiles after accepting the
native clip; an upscaler cannot repair broken mechanics.

This is private local Development only. Technical success does not promote an
asset or replace the 50-step official BF16 production baseline without human
qualification across the project's actual shot corpus.

### Blender REF2VA video-carrier suite

Nix installs six Development graphs under **User workflows →
`minimax-h3-blender-ref2va-development`**. Each graph connects a 24 fps Blender
viewport render directly to core `MiniMaxH3ReferenceToVideo` as `<Video 1>`,
plus three separately owned appearance pictures. The paired 124-frame and
362-frame families contain an unpruned BF16 20-step baseline, a task-matched
Ref2VA Turbo four-step candidate, and a dedicated Ref2VA PDD eight-step
candidate. Source audio is disconnected by default so an empty Blender track
does not suppress prompt-authored sound. Never stack Turbo and PDD; the
15-second accelerated graphs remain duration-qualification candidates. See
`minimax-h3-blender-ref2va.md` for carrier export, authority, prompt, and QA
contracts.

### Curated creative suite

There are three distinct workflow inventories; do not conflate them:

- **147 user workflows:** twelve BF16-adapted Pixaroma Episode 24 graphs, one
  Krea/FLUX Klein BF16 graph, two Turbo character graphs, four RAW BF16
  maximum-quality graphs, 21 guided contest-production graphs, two image-led
  maximum-quality H3 production graphs, two H3 Director Development graphs, six
  H3 acceleration qualification graphs, three Singularity action-candidate
  graphs, six Blender REF2VA video-carrier graphs,
  seven H3 motion-context/keyframe graphs, one full-quality Music 3 graph, seven
  still/video upscaler qualification graphs, four tested H3-output finishing
  graphs, eight Episode 29 graphs, seven pinned Episode 30 graphs, and 54 curated
  graphs installed into the workflow browser.
- **506 official templates:** the complete pinned Comfy Template Library remains
  available through **Templates** without duplicating every graph into user state.
- **Models:** Krea/Edit, H3, FLUX/Klein, Music 3, and still-image upscalers each
  have immutable manifests and completion markers; restricted families retain
  separate legal gates. Other local graphs remain weightless until their own
  profile is licensed, pinned, downloaded, and qualified.

The workflow browser uses Comfy's required 0.11.66 package, while the curated 54
remain sourced from the separately pinned and previously qualified JSON corpus
0.1.37. The newer 0.1.50 JSON silently added active Turbo LoRA nodes to the H3
T2V/I2V templates, and the browser's metadata now demands 0.1.92; the curated
corpus stays on the audited 0.1.37 and those graphs are not promoted into the
production suite without a new topology audit. The curated files come from official immutable
sources, not community workflow aggregators. They provide:

| Folder | Count | Production capabilities |
|---|---:|---|
| `image` | 11 | Krea 2 BF16 T2I, Gokay realism, and style reference; Qwen Image 2512; Qwen Edit 2511/INT8/relight/layers; Flux.2 Klein 9B generation/edit; Z-Image Turbo INT8 |
| `video` | 12 | BF16 MiniMax H3 T2V/I2V/R2V; LTX-2.3 T2V/I2V/FLF/IA2V; HunyuanVideo 1.5 T2V/I2V; Wan 2.2 T2V/I2V/FLF |
| `audio` | 3 | ACE-Step 1.5 music and Stable Audio 3 Medium |
| `3d` | 2 | Hunyuan3D single-view and turbo multiview reconstruction |
| `enhance` | 4 | SeedVR2 image/video restoration, interpolation upscale, and GAN upscale |
| `cloud` | 22 | MiniMax H3; Seedream 5 Pro; Nano Banana 2; Flux; Runway; Veo 3; Wan 2.7; Topaz; ElevenLabs; Seed Audio |

This is deliberately a curated production surface rather than "install every
community JSON." It prioritizes first-party workflows, current model families,
multiple generation/edit/reference modes, audio and 3D coverage, and core/API
nodes that do not require ComfyUI-Manager. Hosted graphs require a Comfy account,
credits, and remote upload. Local non-Krea/H3 graphs require separate model
storage and validation; their presence does not claim that their weights are
installed.

The model-aware adaptation audit found five compatible official graphs that
needed workstation bindings. `image_krea2_turbo_t2i` and the renamed
`image_krea2_turbo_bf16_image_style_reference` both select the BF16 DiT and BF16
Qwen3-VL-4B encoder at the pinned Krea revision; T2I retains the official 8-step
schedule and style reference retains its dedicated LoRA topology. The redundant
INT8 T2I graph is absent. The three official local H3 graphs are published as
`video_minimax_h3_bf16_{t2v,i2v,r2v}` with unpruned BF16 DiTs, BF16 Qwen3-VL-32B,
50 steps, and exact-revision model links. Templates for Mage Flow, Qwen Image,
Flux, Wan, LTX, Hunyuan, and other architectures were not rewritten:
sharing a text encoder or VAE does not make a different DiT compatible.

### Image and video upscaler qualification

Open **User workflows → `image-upscaler-qualification-v1`**. This package is a
finishing bake-off, not a license to mutate canon. The **native masters remain authoritative**;
every upscaled image or video is a versioned derivative, and no derivative
becomes an identity, wardrobe, composition, text, or H3 lineage parent without a
separate explicit acceptance ledger.

For H3 output specifically, open **User workflows →
`minimax-h3-upscaler-local-safe`**. It contains the four same-source profiles
actually tested locally: Lanczos 2×, Real-ESRGAN x4plus→2×, Real-ESRGAN General
x4v3→2×, and SeedVR2 7B FP16 natural video. Lanczos is the no-invention fidelity
default; the Real-ESRGAN graphs are framewise learned alternatives that require
temporal-shimmer review; SeedVR2 remains a generative comparison after its first
H3 trial was rejected for invented grit, harder edges, and excess local contrast.
None can repair semantic or geometric defects already baked into the native H3
frames. The installer removes `minimax-h3-upscaler-research-only` from the live
browser because those unchanged third-party examples require unavailable
classes, absent quantized models, and a learned-latent node whose code license
remains unresolved. Their checksum-identical JSON stays in private Development
research. The declarative SeedVR2 builder also removes upstream's disconnected
`Note` node because that cosmetic class is not installed in the pinned closure.

Install or re-verify all candidates with:

```bash
download-image-upscaler-models
```

The downloader installs six exact artifacts under a single atomic completion
marker:

- official BSD-3-Clause `RealESRGAN_x4plus.pth` and
  `realesr-general-x4v3.pth` release assets;
- Apache-2.0 SeedVR2 FP16 3B, 7B natural, and 7B sharp DiTs plus the FP16 VAE,
  all pinned to `numz/SeedVR2_comfyUI@09ced71023636e9bc8cdf9cdecfb2625d1e691e8`.

The node implementation is independently pinned at
`numz/ComfyUI-SeedVR2_VideoUpscaler@4490bd1f482e026674543386bb2a4d176da245b9`.
ComfyUI cannot write its read-only model path, so runtime auto-download is not a
supported fallback. Missing or corrupt files must fail instead of resolving a
mutable upstream `main` branch.

Before queueing any SeedVR2 graph, wait for an idle queue and run:

```bash
creative-model-phase prepare upscale
```

The seven fixed workflows compare:

1. Lanczos 4× as the zero-hallucination control;
2. Real-ESRGAN x4plus;
3. compact Real-ESRGAN General x4v3;
4. SeedVR2 3B FP16 natural;
5. **SeedVR2 7B FP16 natural**;
6. SeedVR2 7B FP16 sharp as an adversarial oversharpening check;
7. **SeedVR2 7B FP16 natural video finishing** at a 1536-pixel short edge with a
   2688-pixel maximum edge, nine-frame batches, two-frame temporal overlap,
   tiled FP16 VAE, and original audio carried only as a convenience preview.

SeedVR2 uses fixed seed 42, LAB color correction, zero injected noise, and no
quantization. Torch compilation is disabled during qualification to avoid a
machine-specific compile boundary. The 96 GiB GPU runs image candidates untiled;
the video graph uses 1024-pixel VAE tiles and CPU intermediate offload to bound
long-clip memory. For dialogue shots, upscale the visual master first and then
remux the checksum-authoritative PCM dialogue: neither the source video's codec
track nor SeedVR2's carried audio becomes dialogue authority.

Do not choose one winner from apparent crispness alone. The qualification corpus
must include canonical faces, full-body technical wardrobe, an environment, and
small controlled text/line work. Review at 100% and 200% for:

- face geometry, age, eye/lip shape, hair silhouette, and skin texture;
- panel topology, integrated gloves/feet, tiny conductive paths, and edge halos;
- exact palette, gradients, background grain, and medium preservation;
- text duplication, pseudo-text amplification, invented symbols, and seams;
- runtime, peak VRAM, dimensions, deterministic replay, and decompressed pixels;
- video cadence, flicker, face/suit topology drift, batch-boundary pulses, tile
  seams, carried-audio duration, and exact post-upscale dialogue remux timing.

Promote two authorities only after visual review: a **faithful upscaler** for
canonical/reference assets and an optional **restoration upscaler** for visibly
soft presentation renders. SeedVR2 upstream explicitly warns that lightly
degraded AIGC input can be over-detailed or oversharpened; the sharp checkpoint
therefore starts rejected unless the evidence overturns that presumption.

After the final job and an idle queue, release the family with:

```bash
creative-model-phase release
```

### Hosted Krea partner nodes

Use these only when hosted Medium/Large is desired and remote upload is
acceptable:

- **Krea2ImageNode**: Medium Turbo, Medium, or Large; prompt, ratio,
  resolution, creativity, seed, optional moodboard UUID.
- **Krea2StyleReferenceNode**: chain up to ten uploaded style images with
  strength from -2 to 2, then connect to `Krea2ImageNode`.

Medium is positioned for expressive illustration; Large for expressive
photorealism. Partner references are uploaded to Comfy API storage. This is
not the private local path.

## 6. Use Blackfrost Qwen as the prompt author

### Refusal-suppressed BF16 prompt author

The prompt author is
[`Blackfrost-AI/Qwen3.8-27B-ABLITERATED-BF16`](https://huggingface.co/Blackfrost-AI/Qwen3.8-27B-ABLITERATED-BF16),
pinned at revision `9d85770e5eb602322b4bceef55beda357e0bd0ca`. It is a
weight-level derivative of `Qwen/Qwen3.8-27B` with a reduced refusal surface —
**not** the upstream safety-stock checkpoint, and it must not be represented as
one. Blackfrost reports 11 residual refusals across 450 cases (2.4%).

All 31 artifacts total 55,586,061,398 bytes and are pinned by exact size and
SHA-256 in a checked-in manifest that is itself digest-pinned, so a tampered
manifest fails before any network access. The checkpoint is structurally
identical to the stock `/models/Qwen3.8-27B` — same
`Qwen3_5ForConditionalGeneration` architecture, same `qwen3_5_text` 262144-token
contract, same 64 layers — so it serves through the qualified TP1 vLLM profile
unchanged. The downloader refuses any structural divergence, including an
unexpected quantization config.

Download and activate:

```bash
bash scripts/inference/qwen38/download-qwen38-27b-blackfrost-abliterated-bf16.sh
docker logs -f qwen38-27b-blackfrost-abliterated-bf16-model-dl
bash scripts/comfyui/activate-creative-stack.sh
```

Xet is deliberately disabled in that downloader. `hf-xet` 1.6.0 stalls on this
workstation for this repository — every shard `.incomplete` file sits at zero
bytes with no transfer. Standard Hub HTTPS is slower but resumable and
observable.

Decoding defaults to target-only. DFlash2 speculation pairs the official draft
with the abliterated target and stays opt-in behind
`QWEN_BLACKFROST_SPECULATION=dflash2` until target-only output has been compared
here. The repository's GGUF and NVFP4 releases are not installed: GGUF is a
llama.cpp path this stack does not serve, and NVFP4 measures roughly 10% higher
perplexity with no coding, tool-use, or long-context validation.

Add **creative → Blackfrost Qwen → Blackfrost Qwen Creative Prompt**.

Inputs:

- `task`: `Krea 2 image`, `MiniMax H3 base`, or `MiniMax H3 reference`;
- `brief`: the human creative brief;
- `duration_seconds`: 4–15 for H3 planning;
- `aspect_ratio`;
- `reasoning_strength`: `low` or `xhigh`, default `xhigh` — Qwen3.8 implements
  exactly these two efforts, so the levels it would silently fall back on are
  not offered;
- `max_tokens`: default 4096;
- `reference_manifest`: required for H3 reference mode.

Outputs:

- `prompt`: connect this directly to the generation node's prompt input;
- `reasoning`: optional inspection/debug output; never feed it to generation.

The node:

- defaults to the Nix-configured loopback endpoint
  `http://127.0.0.1:8000/v1/chat/completions`; an operator can deliberately
  override the base with `MUSE_GLIMMER_BASE_URL`;
- reads the bearer key from the mode-0600 Blackfrost Qwen key file on each request;
- never stores the key in workflow JSON or a UI widget;
- uses Qwen's sampling defaults (`temperature=1`, `top_p=.95`, `top_k=20`) and
  maps reasoning through `chat_template_kwargs.reasoning_effort` alongside
  `enable_thinking` and `preserve_thinking`;
- fails closed if the key is missing, permissive, empty, or Blackfrost Qwen is down.

### Krea recipe

```text
Blackfrost Qwen Creative Prompt [task=Krea 2 image]
  prompt → Krea-2 local subgraph “Text String (User Prompt)”
          → sampler → VAE Decode → SaveImage
```

If the template prompt is a widget, right-click it and choose **Convert widget
to input**, then connect Blackfrost Qwen's `prompt` output.

### H3 API recipe

```text
creative brief
  → Blackfrost Qwen Creative Prompt [MiniMax H3 base/reference]
  → optional MinimaxHailuo03ContextIRNode
  → H3 Text / First-Last-Frame / Reference node
  → optional MinimaxHailuo03RegenerateNode (2K)
  → SaveVideo
```

Blackfrost Qwen supplies story, shot, and sound judgment. Context IR is the provider's
multimodal rewrite and is useful when the same references can be supplied in
the same order. Do not assume they are equivalent; save both prompts in the
workflow record.

## 7. Best MiniMax H3 API nodes — usable now

Search `MiniMax H3` in the node menu or load the official API templates:

- `api_minimax_h3_t2v`: text-to-video with native stereo audio;
- `api_minimax_h3_flf2v`: required first frame, optional last frame;
- `api_minimax_h3_r2v`: references for identity, style, motion, camera, voice;
- `MinimaxHailuo03ContextIRNode`: hosted multimodal prompt enhancement;
- `MinimaxHailuo03RegenerateNode`: re-render an unmodified 768p H3 output at
  2K with the exact original prompt and references.

The class names retain `Hailuo03`, but their model selector is **MiniMax H3**.
They are the current built-in H3 partner nodes, not old Hailuo 02 nodes.

### Reference constraints

- up to 9 images;
- up to 3 videos, each 2–15 seconds, no more than 15 seconds total;
- videos at approximately 23.976–60 FPS;
- up to 3 audio clips, each 2–15 seconds, no more than 15 seconds total;
- audio references require at least one image or video anchor;
- images at least 256×256 and aspect ratio 0.4–2.5;
- use the same media in the same order for Blackfrost Qwen manifest, Context IR,
  generation, and 2K regeneration.

Assign every reference one job:

```text
Image 1: subject identity and face proportions.
Image 2: wardrobe materials and palette only.
Video 1: camera orbit and pacing only.
Audio 1: voice timbre and cadence only.
```

For local H3 syntax after licensing, labels become `<Picture 1>`, `<Video 1>`,
and `<Audio 1>`. The Blackfrost Qwen node's manifest is passed through verbatim, so use
labels appropriate to the target node.

### Best hosted production chain

1. Generate Krea 2 concept frames locally.
2. Choose and manually review the exact references.
3. Ask Blackfrost Qwen for four micro-film concepts; select one yourself.
4. Ask Blackfrost Qwen to compile the selected concept as H3 reference mode.
5. Run Context IR with the same media order.
6. Generate a 5-second preview.
7. Check identity, motion, dialogue timing, audio sync, and disclosure needs.
8. Generate the final 4–15-second 768p source.
9. Pass the **unmodified** source, exact prompt, and same references to
   Regenerate for 2K.
10. Archive prompts, references, seed, node versions, cost, and output paths.

## 8. Local H3 nodes — ready only after authorization

ComfyUI core already includes:

- `EmptyMiniMaxH3LatentAV`;
- `MiniMaxH3ImageToVideo` for T2V/I2V/first-last-frame;
- `MiniMaxH3ReferenceToVideo` for image/video/audio references;
- `MiniMaxH3AddGuide` for image, clip, or audio anchors at arbitrary frames;
- `MiniMaxH3SigmaShift` with baseline video shift 12 and audio shift 3;
- core model/CLIP/VAE loaders, sampler, `CreateVideo`, and `SaveVideo`.

With separate authorization in force, install the pinned maximum-quality BF16 profile:

```bash
MINIMAX_H3_ACCEPT_LICENSE=yes MINIMAX_H3_AUTHORIZED=yes \
  bash scripts/comfyui/download-minimax-h3-models.sh
```

The manifest downloads both original unpruned BF16 task families, the shared
Qwen3-VL-32B BF16 encoder, video/audio VAEs, and all three optional Turbo LoRAs:
eight artifacts, 195,748,912,288 bytes total. H3 uses Nix-managed `hf-xet` for
the three oversized BF16 artifacts and preserves its local staging metadata
across retries, so interrupted transfers resume instead of restarting. The
maximum-quality baseline does not apply a Turbo LoRA and retains the original
50-step schedule. Start from the official Comfy templates:

- `video_minimax_h3_t2v`;
- `video_minimax_h3_i2v`;
- `video_minimax_h3_r2v`.

### Wushu Action V7 — private local qualification only

The public Wushu Action V7 repository declares its license only as `other` and
contains no explicit Production or commercial-use grant. Its 924-clip training
set is described but not sourced. The adapter therefore remains a private local
Development experiment, never a Production dependency or authority. The H3
base-model license and separate territorial authorization still apply.

Install only the Ref2VA NO-ADALN variant, which is the upstream file intended
for BF16/non-ConvRot Ref2VA models:

```bash
MINIMAX_H3_ACCEPT_LICENSE=yes \
MINIMAX_H3_AUTHORIZED=yes \
MINIMAX_H3_WUSHU_V7_RESEARCH_ONLY=yes \
  bash scripts/comfyui/download-minimax-h3-wushu-v7-lora.sh
```

The downloader pins repository revision `9abd1a8ae5edf0c8a1aea541bfd58b778273ca6a`,
310,167,928 bytes, and SHA-256
`f070becda73c65a19a8204384db51bb8204d2303055852172c25aa699589326e`.
The qualification runner stacks it after the official task-matched Ref2VA Turbo
adapter at strength **0.5**, before `MiniMaxH3SigmaShift`. This isolates one new
variable against the existing four-step control. The profile remains 960×544,
Euler/simple, four steps, CFG 1, and shifts 12/3.

Do not import either upstream workflow: they select lower-precision models and
unqualified custom nodes, mix additional adapters, and use contradictory
strength/sampler recipes. Use the existing core-node runner profile
`wushu-v7-turbo-native`, include `wushu_action,` at the start of the authored
prompt, and retain every output as `captured-awaiting-user-review`,
`authority: none`, and `semanticAcceptance: false`.

The practical single-GPU Comfy profile uses pruned INT8 ConvRot diffusion,
NVFP4-AWQ Qwen3-VL-32B, FP16 video VAE, and FP32 audio VAE. It occupies roughly
42.5 GB of weight files before optional LoRAs and leaves useful activation
headroom on one 96 GB card. This is the official practical Comfy profile, not
the maximum-fidelity original BF16 baseline.

### How the full BF16 profile is intended to run on one 96 GB GPU

#### The short version

**You do not manually unload the encoder, DiT, and VAEs between nodes in one
queued H3 job.** Queue one correctly constructed graph. ComfyUI requests each
component when that phase executes and its model manager evicts or partially
offloads the previous component to make room.

The operator has only three memory-management responsibilities:

1. before an H3 job, clear any **previous Krea or other H3 job** from ComfyUI;
2. build the graph with **exactly one H3 diffusion family**—FL2VA or REF2VA,
   never both;
3. between FL2VA and REF2VA jobs, clear ComfyUI again, or restart the service for
   a guaranteed clean GPU1 and process cache.

Do **not** split prompt encoding, diffusion, and decode into separate queue
submissions. Conditioning and the packed audio/video latent are in-memory graph
values. The phase hand-off belongs inside one ComfyUI execution.

#### Three different meanings of “loaded”

**Disk inventory is not simultaneous VRAM residency.** Confusion usually comes
from treating disk, host RAM, and VRAM as one pool:

| Location/state | Meaning | What the operator does |
|---|---|---|
| On disk under `/models/comfyui` | The file is available to a loader selector. It consumes no RAM or VRAM. | Both DiT families may remain on disk permanently. |
| Materialized/offloaded in host RAM | ComfyUI has created a model object or moved weights off GPU1. This still consumes the workstation's 91 GiB RAM. | Let the RAM-pressure cache evict unused outputs; use `/free` or restart between model families. |
| Resident or partially resident in GPU1 VRAM | The component is available for the current compute phase. In normal-VRAM mode ComfyUI may keep only part of a model resident. | Do not force residency or add third-party unload nodes. Watch the measured peak. |

A loader node appearing earlier in the graph does **not** mean every selected
file is simultaneously resident in VRAM. Loader nodes produce ComfyUI model
objects. Prompt encoding, sampling, and VAE encode/decode then ask the model
manager to make their particular model resident. Conversely, “unloaded from
VRAM” does not necessarily mean “deleted from RAM”; it can mean moved to CPU,
partially offloaded, or retained in the execution cache.

The complete 195.75 GB download therefore does not need to fit in VRAM or RAM at
once. Host RAM is still a real constraint during hand-offs, so the raw weight
arithmetic below is a **qualification hypothesis, not proof that the full BF16
workflow fits**.

#### Pick exactly one task family per saved workflow

Nix publishes three workstation-bound copies of the official templates instead
of one graph with both DiTs and a switch:

| Saved workflow | Immutable upstream | Diffusion selector | Purpose |
|---|---|---|---|
| `video_minimax_h3_bf16_t2v` | `video_minimax_h3_t2v` | `minimax_h3_fl2va_bf16.safetensors` | Text-to-video/audio |
| `video_minimax_h3_bf16_i2v` | `video_minimax_h3_i2v` | `minimax_h3_fl2va_bf16.safetensors` | First frame, last frame, or both |
| `video_minimax_h3_bf16_r2v` | `video_minimax_h3_r2v` | `minimax_h3_ref2va_bf16.safetensors` | Image/video/audio references |

The T2V/I2V copies rewrite both the exposed subgraph widgets and their internal
loaders. The R2V copy rewrites its individual `UNETLoader`, `CLIPLoader`, and
`VAELoader` metadata. Do not manually change the immutable upstream templates.

All three use:

- text encoder: `qwen3vl_32b_minimax_h3_bf16.safetensors`;
- video VAE: `minimax_h3_video_vae_fp16.safetensors`;
- audio VAE: `minimax_h3_audio_vae_fp32.safetensors`;
- `UNETLoader` weight dtype: `default`—the file itself is BF16;
- `CLIPLoader` type: `minimax`, device: `default`;
- batch size 1;
- no Turbo LoRA for the maximum-quality 50-step baseline.

Delete, disconnect, or mute unrelated output branches before queueing. ComfyUI
executes every active output branch needed by the prompt; merely moving an
unused Krea or second H3 branch to the side does not make it inert.

#### Image-led production workflows and safe phase control

After the still-image pass is complete, use the two purpose-built workflows in
**User workflows → `minimax-h3-production-bf16`**:

1. `01 MiniMax H3 BF16 FL2VA - First Frame Production` accepts an approved
   opening frame and exposes an optional last-frame input on the native H3
   subgraph. It selects only unpruned BF16 FL2VA.
2. `02 MiniMax H3 BF16 REF2VA - Character References Production` starts with
   Picture 1 as identity geometry and Picture 2 as wardrobe, style, or
   environment evidence. It selects only unpruned BF16 REF2VA and defaults to
   `ref_image_size=match`.

Both default to 1344×768, five seconds/124 frames, batch 1, 50 steps, BF16
Qwen3-VL-32B, the native video/audio VAEs, and no Turbo LoRA. Neither graph
contains Krea loaders or a second H3 diffusion family. Their visible phase note
contains the exact safe command.

Before the first FL2VA job or after changing from REF2VA:

```bash
creative-model-phase prepare h3-fl2va
```

Before the first REF2VA job or after changing from FL2VA:

```bash
creative-model-phase prepare h3-ref2va
```

The command checks both running and pending queues, fails if either is nonempty,
uses native `POST /free`, checks the queue again, and records only the prepared
family. It does not preload 66 GB of weights: queueing the matching workflow
loads Qwen, its one DiT, and each VAE on demand. After the saved output completes
and the queue is idle, either retain the same family for the next scene or run:

```bash
creative-model-phase release
```

There is intentionally no in-graph unload node. An output node that unloads its
own graph can race decode or invalidate cached latent values; mutable unload
extensions also bypass the native model manager. Phase control remains an
idle-job operation outside the graph.

#### What happens automatically inside one queued job

The exact phase order differs slightly by task because the native H3
conditioning nodes perform their own preprocessing.

**T2V / FL2VA without keyframes**

1. The loaders expose the BF16 Qwen encoder, FL2VA DiT, and two VAEs as model
   objects.
2. `MiniMaxH3ImageToVideo` asks Qwen3-VL-32B to encode the prompt.
3. `SamplerCustomAdvanced` requests the FL2VA DiT. Before loading it, ComfyUI's
   `load_models_gpu()` calls its memory-release path and can evict or partially
   offload Qwen from GPU1.
4. The sampler produces one packed latent containing video and audio streams.
5. `VAEDecode` requests the video VAE; `VAEDecodeAudio` requests the audio VAE.
   Each request can evict the DiT or the other VAE as necessary.
6. `CreateVideo` muxes decoded frames and audio; `SaveVideo` writes the result.

**I2V / FL2VA with first or last frames**

1. `MiniMaxH3ImageToVideo` first encodes the prompt with Qwen.
2. It then requests the video VAE to encode the supplied keyframe or keyframes.
   This is already a Qwen → VAE phase transition before sampling.
3. The sampler requests only the FL2VA DiT and produces the packed latent.
4. Video and audio decode proceed through their respective VAEs.

**R2V / REF2VA**

1. `MiniMaxH3ReferenceToVideo` requests the video and/or audio VAEs to encode the
   supplied references.
2. It then requests Qwen to encode the prompt plus reference presentation.
3. The sampler requests only the REF2VA DiT. Reference latents remain graph data
   and are supplied at each sampling step; the FL2VA DiT is not involved.
4. Video and audio VAEs decode the packed result, then `CreateVideo` muxes it.

These are automatic transitions. Do not press `/free`, restart ComfyUI, or stop
the service while a prompt is running; doing so invalidates the in-memory job.

#### Why the arithmetic is plausible—but not yet a qualification result

Physical GPU1 reports 97,887 MiB = 95.59 GiB. The service starts with
`--reserve-vram 8`, so ComfyUI targets roughly 87.59 GiB for managed weights and
workspace:

| Compute phase | Principal resident weights | File size | Raw margin inside the 87.59 GiB budget |
|---|---|---:|---:|
| Prompt encoding | Qwen3-VL-32B BF16 | 47.97 GiB | 39.62 GiB |
| Diffusion | one BF16 DiT | 61.73 GiB | 25.86 GiB |
| Diffusion with optional Turbo | one DiT + one LoRA | 63.55 GiB | 24.04 GiB |
| Decode | video + audio VAEs | 5.41 GiB | 82.18 GiB |

The margin must also cover conditioning, packed video/audio latents, reference
latents, attention workspace, temporary copies, decoded frames, and allocator
fragmentation. REF2VA with `ref_image_size=max`, several videos, or long audio
can consume much more than the weight-only table suggests. During a GPU phase,
offloaded weights and cached node outputs also consume host RAM.

ComfyUI 0.34.0 runs its RAM-pressure cache by default. On this 91 GiB host it
tries to retain roughly 9 GiB of free RAM and evicts cached node outputs as
pressure rises. Its model manager also supports partial GPU residency. Those are
safety mechanisms, not a guarantee: the full BF16 profile remains unqualified
until both FL2VA and REF2VA complete while measured VRAM and RAM stay healthy.

#### Exact operator workflow for the first BF16 qualification

1. Activate the creative profile normally. This stops the normal TP2 Qwen
   backend, leaves Blackfrost Qwen on physical GPU0, and gives physical GPU1 to ComfyUI:

   ```bash
   cd ~/.dotfiles
   bash scripts/comfyui/activate-creative-stack.sh
   ```

2. Confirm the queue is empty **before** clearing memory:

   ```bash
   curl -fsS http://127.0.0.1:8188/queue |
     jq -e '(.queue_running | length) == 0 and (.queue_pending | length) == 0'
   ```

3. Clear models and execution cache left by Krea or an earlier H3 family:

   ```bash
   curl -fsS \
     -H 'Content-Type: application/json' \
     --data '{"unload_models":true,"free_memory":true}' \
     http://127.0.0.1:8188/free >/dev/null
   sleep 2
   ```

   `unload_models` releases registered GPU models. `free_memory` also resets the
   execution cache and triggers garbage collection. The endpoint asks the
   ComfyUI worker to perform the cleanup; call it only with an idle queue.

4. Verify the clean baseline:

   ```bash
   nvidia-smi --id=1 \
     --query-gpu=index,memory.used,memory.free \
     --format=csv,noheader,nounits
   free -h
   curl -fsS http://127.0.0.1:8188/system_stats | jq '{
     ram_free_gib: (.system.ram_free / 1073741824),
     gpu: [.devices[] | {
       name,
       vram_free_gib: (.vram_free / 1073741824),
       torch_vram_free_gib: (.torch_vram_free / 1073741824)
     }]
   }'
   ```

   `nvidia-smi --id=1` means physical GPU1. Because the service sets
   `CUDA_VISIBLE_DEVICES=1`, ComfyUI logs call that same card `cuda:0`; this is
   renumbering inside the process, not use of physical GPU0.

5. Open only `MiniMax H3 BF16 — T2V`. Start with:

   - 1344×768 or 768×1344;
   - approximately 5 seconds / 124 frames;
   - batch size 1;
   - 50 steps;
   - no Turbo LoRA;
   - fixed seed;
   - one queued prompt, no parallel Krea job.

6. In another terminal, record both GPU1 and host memory while the graph runs:

   ```bash
   watch -n 1 'nvidia-smi --id=1 \
     --query-gpu=timestamp,memory.used,memory.free,utilization.gpu \
     --format=csv,noheader,nounits; free -h | sed -n "1,2p"'
   ```

   Follow model transitions separately:

   ```bash
   journalctl -fu comfyui | grep --line-buffered -E \
     'Requested to load|loaded completely|loaded partially|Unloading|OOM|out of memory'
   ```

7. After T2V succeeds, save the output and peak measurements. Clear memory again
   with `/free`, then qualify I2V with one keyframe.

8. Before R2V, use `/free` again—or use the stronger clean-slate operation:

   ```bash
   sudo systemctl restart comfyui.service
   ```

   Restarting ComfyUI releases all process-owned GPU1 VRAM and host RAM. It does
   not stop Blackfrost Qwen on GPU0. Wait for `http://127.0.0.1:8188/system_stats` before
   queueing `MiniMax H3 BF16 — R2V`.

9. Qualify R2V conservatively: one image, `ref_image_size=match`, 124 frames,
   batch 1, no Turbo. Add references, use `max`, or increase duration only after
   the baseline succeeds.

Repeated jobs using the **same** family may keep the cache for faster reloads if
RAM remains healthy. Always clear between Krea and H3, between FL2VA and REF2VA,
after an OOM, or whenever selector changes make residency uncertain.

#### What not to do

- Do not connect FL2VA and REF2VA loaders to one active output graph.
- Do not queue T2V/I2V and R2V simultaneously.
- Do not queue Krea and H3 simultaneously on GPU1.
- Do not set the 48 GiB Qwen `CLIPLoader` to `cpu` as a first workaround; that
  moves compute and pressure to the 91 GiB host rather than solving residency.
- Do not add mutable “model unload” custom nodes. Native model management and the
  loopback `/free` endpoint are the supported controls.
- Do not call `/free` between nodes of a running graph.
- Do not interpret a low post-phase `nvidia-smi` value as proof that RAM is free;
  inspect both `/system_stats` and `free -h`.
- Do not call the profile qualified from file-size arithmetic alone.

#### Failure and recovery decision tree

| Symptom | Meaning | Recovery |
|---|---|---|
| GPU OOM during Qwen | Prompt/reference tokens or transient workspace exceeded the phase margin. | Restart ComfyUI; retry T2V with no references, 124 frames, batch 1. |
| GPU OOM during sampling | DiT plus latent/attention workspace exceeded GPU1. | Restart; keep 768 short edge, reduce duration/references; do not add Turbo. |
| GPU OOM during decode | Decoded-frame or VAE workspace peak exceeded the remaining memory. | Restart; reduce duration first, then resolution; use tiled decode only after validating H3 compatibility. |
| Host RAM approaches zero or swap thrashes | Offloaded weights plus cached graph values exceed practical host memory. | Restart; use one output branch and fewer references. If it recurs, use the practical quantized profile. |
| FL2VA works but REF2VA fails | Reference latents/tokens make REF2VA materially heavier. | Use `match`, one short reference, and 124 frames; otherwise use the practical profile or a future TP2 profile. |
| Memory remains allocated after `/free` | Worker cleanup has not run yet, or a graph/cache still owns references. | Confirm queue idle; wait; if still retained, restart `comfyui.service`. |

The official practical artifacts are the known lower-memory fallback, but the
maximum-BF16 downloader does **not** install them. They require their own pinned,
checksum-verified profile before these selectors can be used:

- `minimax_h3_fl2va_pruned_int8_convrot.safetensors` or
  `minimax_h3_ref2va_pruned_int8_convrot.safetensors`;
- `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`;
- the same video/audio VAEs.

That practical profile is not the requested maximum-fidelity baseline, but it is
preferable to an unstable BF16 run. A future full-BF16 TP2 profile could provide
more aggregate VRAM, but it would own both GPUs: Blackfrost Qwen and ComfyUI GPU generation
would have to stop. It is not part of the current single-GPU ComfyUI profile.

| Concurrent work | Current status |
|---|---|
| Blackfrost Qwen on GPU0 + Krea on GPU1 | Supported |
| Blackfrost Qwen on GPU0 + one full BF16 H3 family on GPU1 | Candidate topology; must pass the qualification above |
| Krea + H3 generating on GPU1 | Unsupported; serialize and clear between them |
| FL2VA + REF2VA in one active graph | Unsupported and unnecessary |
| Full BF16 H3 TP2 over both GPUs | Separate future profile; Blackfrost Qwen and ComfyUI generation must stop |

## 9. Generate original music locally with MiniMax Music 3

### Install the full-quality profile

The declarative workflow is installed before the weights. Download only after
reviewing and accepting the original community license:

```bash
cd ~/.dotfiles
MINIMAX_MUSIC3_ACCEPT_LICENSE=yes \
  bash scripts/comfyui/download-minimax-music3-models.sh
```

The immutable profile is `Comfy-Org/MiniMax-Music-3` at revision
`6baad88896848433857c170ba4f05d2ea9d5f218`:

| File | Bytes | SHA-256 |
|---|---:|---|
| `diffusion_models/minimax_music3_dit_fp16.safetensors` | 4,914,197,682 | `45494a2b6b69af115902ff28eaf54118d19067aa54da01000f3e3efce7ba0e34` |
| `text_encoders/minimax_music3_text_encoder_bf16.safetensors` | 18,472,478,038 | `9805d045978ce917cd1e6327b5cd8b85df1a46e4c69b61c9acf3eb29891c3958` |
| `vae/minimax_music3_dav.safetensors` | 216,696,128 | `2a32155b769be01445fcc2a8663b910fc9e1751e18dc1c3ec528064512d9ef0c` |

Total installed bytes: **23,603,371,848** (21.98 GiB). The downloader publishes
`/models/comfyui/.minimax-music3-full-quality-complete` only after all three
files pass exact size and checksum verification. It preserves retry staging,
installs with mode 0640, and never uses mutable Hub branches.

Verify:

```bash
test -f /models/comfyui/.minimax-music3-full-quality-complete
sha256sum -c <(tail -n 3 /models/comfyui/.minimax-music3-full-quality-complete)
```

### Run the full-quality workflow

Open **User workflows → `minimax-music3-full-quality` → `01 MiniMax Music 3 -
Full Quality FP16 DiT + BF16 Encoder`**. Before queueing:

```bash
creative-model-phase prepare music3
```

The graph uses:

- FP16 DiT, not INT8;
- unpruned BF16 text encoder, not the official template's pruned INT8 default;
- full DAV audio decoder;
- 30 Euler/simple steps;
- CFG 1.7;
- untiled decode on the 96 GiB GPU;
- one fixed seed shared by text encoding and diffusion;
- 60 seconds as the initial qualification duration.

Caption input has three sections: **Global Metadata**, **Vocal Details**, and
**Arrangement**. Lyrics use explicit structural tags such as `[Intro]`,
`[Verse]`, `[Pre-Chorus]`, `[Chorus]`, `[Bridge]`, `[Instrumental]`, and
`[Outro]`. Use the project-local, revision-pinned `music-caption-rewriter`
skill for caption structure, but keep lyrics and creative identity original.

Generate a 60–90 second proof track before a full song. Record caption, lyrics,
seed, requested duration, actual duration, output path, and SHA-256. Measure the
actual beat/downbeat map after generation; requested BPM is not acceptance
evidence.

When the queue is idle, either retain Music 3 for another track or release it:

```bash
creative-model-phase release
```

Never switch to Krea or H3 during an active Music 3 graph.

### Local H3 performance synchronization

Episode 29's BF16 REF2VA workflows include image-plus-audio speech and singing
paths. This gives the local stack an audio-reference route without Seedance or
hosted generation:

1. cut an accepted Music 3 master to a 4–15 second excerpt on measured bar
   boundaries;
2. use one accepted identity or group keyframe and the audio excerpt;
3. run `creative-model-phase prepare h3-ref2va`;
4. queue only the matching local REF2VA audio-sync workflow;
5. inspect at least nine frames plus dense mouth/formation samples;
6. accept only if identity, choreography, mouth behavior, and audio alignment are
   all visible.

Do not claim exact lip-sync from prompt intent. If audio conditioning drifts,
retain the song as the editorial master, generate music-blind movement, and cut
accepted visual spans to the measured beat map.

## 10. Make a character-driven short film, one scene at a time

### Are all the starting workflows present?

**The workflow definitions needed for this production loop are declaratively
present, but that does not by itself mean every local generation path is ready
to run.** There are four separate readiness gates:

1. **Definition present:** the JSON or native node exists in the pinned Nix
   closure.
2. **Installed generation active:** that closure has been switched and ComfyUI
   has started once to install the user workflows.
3. **Weights ready:** the checksum marker and artifacts are in `/models`, not
   merely in the user-owned download staging tree.
4. **Runtime qualified:** the exact graph has completed on this hardware with
   acceptable RAM, VRAM, quality, and stability.

The starting surface is:

| Production job | Open this | Where it appears | Additional readiness requirement |
|---|---|---|---|
| Canonical character image | `image_krea2_turbo_t2i` | User workflows → `creative-suite/image` | Krea production marker in `/models/comfyui` |
| Documentary-photoreal Krea exploration | `image_krea2_turbo_bf16_realism` | User workflows → `creative-suite/image` | Krea production marker plus `.krea2-realism-lora-32f0436-v1.complete`; Development A/B before authority use |
| Fast/direct Krea generation | `1a. Krea 2 Text to Image - Simple` | User workflows → `pixaroma-ep24-krea2-bf16` | Krea BF16 marker and pinned enhancer/Pixaroma nodes |
| Detailed or 2K Krea generation | `2a. ... Extra Pass` or `2d. ... - 2K` | User workflows → `pixaroma-ep24-krea2-bf16` | Additional GPU time and memory for the 1.5× latent pass |
| Lower-refusal Krea experiment | `3a`, `3b`, or `3c` Abliterated BF16 | User workflows → `pixaroma-ep24-krea2-bf16` | Verified abliterated BF16 encoder; compare against the matching standard graph |
| 8B-authored Krea image with realistic finish | `3d. ... Prompt Enhancer + FLUX.2 Klein Realism - Abliterated BF16` | User workflows → `pixaroma-ep24-krea2-bf16` | BF16 8B Heretic is prompt-only; BF16 4B conditions Krea; Klein license and marker required |
| Photoreal final still/refinement | `Krea 2 Turbo BF16 + FLUX.2 Klein 9B BF16 - Detail Daemon` | User workflows → `krea2-flux2-klein9b-bf16` | Non-commercial FLUX license accepted; separate five-artifact marker; serialize on GPU1 |
| Style-preserving single character view | `Krea 2 Single-View Character + Optional Realism and FLUX.2 Klein 9B BF16` | User workflows → `krea2-character-sheet-bf16` | One canonical subject; 1:1 source/output; identity-first `ref_boost=1`; both realism LoRAs bypassed; FLUX outputs muted |
| Native three-panel character sheet | `Krea 2 Three-Panel Character Sheet BF16` | User workflows → `krea2-character-sheet-bf16` | Approved reference feeds semantic and VAE appearance-token paths; independent 1536×768 target latent; one Krea pass and save |
| Undistilled maximum-quality Krea suite | `01`–`04 Krea 2 RAW BF16...` | User workflows → `krea2-max-quality-bf16` | RAW T2I 52/3.5; RAW Identity 20/3; RAW three-panel; RAW→full-BF16 Klein; no Turbo enhancer or active unqualified realism LoRA |
| Guided skill-to-graph production path | `01`–`21` ordered character, still, finish, and H3 workflows | User workflows → `contest-production-bf16` | Paste approved Blackfrost Qwen prompts directly; obey each graph's titled reference roles; Turbo previews and RAW/H3 production remain separate |
| Approved first/last frame → maximum-quality video | `01 MiniMax H3 BF16 FL2VA - First Frame Production` | User workflows → `minimax-h3-production-bf16` | Prepare `fl2va`; unpruned BF16 FL2VA/Qwen; 50 steps; no Krea or Turbo |
| Character references → maximum-quality video | `02 MiniMax H3 BF16 REF2VA - Character References Production` | User workflows → `minimax-h3-production-bf16` | Prepare `ref2va`; unpruned BF16 REF2VA/Qwen; start with two images and `match` |
| Style-led character image | `image_krea2_turbo_bf16_image_style_reference` | User workflows → `creative-suite/image` | Krea BF16 DiT/encoder and style-reference LoRA |
| Identity-preserving views and expressions | `Krea 2 + Edit Lora` or `Krea 2 + Edit Lora - Custom Ratio` | User workflows → `pixaroma-ep30` | Krea Identity Edit weights and pinned edit nodes |
| Character in a designed location | `Krea 2 + Edit Lora - Character and Background` | User workflows → `pixaroma-ep30` | Character and background reference images |
| Wardrobe variants | `Krea 2 + One Image Outfit Lora` or `Krea 2 + Outfit Transfer 2` | User workflows → `pixaroma-ep30` | Outfit-transfer weights and clean clothing references |
| Story, screenplay, and scene cards | Blackfrost Qwen in Pi | Select `desktop-vllm/qwen3.8-27b-blackfrost-abliterated` | Blackfrost Qwen target and DFlash draft markers; Blackfrost Qwen endpoint healthy |
| Per-scene H3 prompt compilation | `Blackfrost Qwen Creative Prompt` | Add node → creative → Blackfrost Qwen | Blackfrost Qwen endpoint healthy; accepted scene card already written |
| Text-only local H3 scene | `Minimax H3 - Text to video` | User workflows → `pixaroma-ep29-h3-bf16` | Local H3 marker; BF16 FL2VA graph is already adapted |
| First-frame local H3 scene | `Minimax H3 - Image to video FF (First Frame)` | User workflows → `pixaroma-ep29-h3-bf16` | Local H3 marker and accepted Krea keyframe |
| First+last or last-only local H3 scene | `Minimax H3 - Image to video FFLF` or `Minimax H3 - Image to video LF (Last Frame)` | User workflows → `pixaroma-ep29-h3-bf16` | Local H3 marker and matching-ratio keyframes |
| Character/reference-led local H3 scene | `Minimax H3 - Reference Two Images` or `Minimax H3 - Reference Three Images` | User workflows → `pixaroma-ep29-h3-bf16` | Local H3 marker; BF16 REF2VA graph is already adapted |
| Fast action/combat candidate | `00` quality, `01` fast, or `02` official A/B control | User workflows → `minimax-h3-singularity-v1.3-action-development` | Base H3 marker plus Singularity v1.3 marker; prepare `h3-ref2va`; four role-separated references; Development only |
| Audio-led performance | `Minimax H3 - Reference Image + Audio Sync - SPEAK` or `... - SING` | User workflows → `pixaroma-ep29-h3-bf16` | Local H3 marker; consented ≤15-second audio and one identity image |
| Hosted H3 scene | `api_minimax_h3_t2v`, `api_minimax_h3_flf2v`, or `api_minimax_h3_r2v` | User workflows → `creative-suite/cloud` | Comfy account, credits, and acceptance of remote upload |

The complete pinned Template Library also remains available through the
**Templates** button. Its three practical local H3 templates remain untouched
upstream references. Maximum-quality official copies appear under
`creative-suite/video`, while the Episode 29 workflows provide additional
Pixaroma control surfaces under their own folder.

After switching the NixOS generation and starting ComfyUI once, verify the user
workflow inventory:

```bash
test "$(find /var/lib/comfyui/user/default/workflows/pixaroma-ep24-krea2-bf16 \
  -type f -name '*.json' | wc -l)" -eq 12
test "$(find /var/lib/comfyui/user/default/workflows/pixaroma-ep29-h3-bf16 \
  -type f -name '*.json' | wc -l)" -eq 8
test "$(find /var/lib/comfyui/user/default/workflows/pixaroma-ep30 \
  -type f -name '*.json' | wc -l)" -eq 7
test "$(find /var/lib/comfyui/user/default/workflows/krea2-flux2-klein9b-bf16 \
  -type f -name '*.json' | wc -l)" -eq 1
test "$(find /var/lib/comfyui/user/default/workflows/krea2-character-sheet-bf16 \
  -type f -name '*.json' | wc -l)" -eq 2
test "$(find /var/lib/comfyui/user/default/workflows/krea2-max-quality-bf16 \
  -type f -name '*.json' | wc -l)" -eq 4
test "$(find /var/lib/comfyui/user/default/workflows/contest-production-bf16 \
  -type f -name '*.json' | wc -l)" -eq 21
test "$(find /var/lib/comfyui/user/default/workflows/minimax-h3-production-bf16 \
  -type f -name '*.json' | wc -l)" -eq 2
test "$(find /var/lib/comfyui/user/default/workflows/minimax-h3-singularity-v1.3-action-development \
  -type f -name '*.json' | wc -l)" -eq 3
test "$(find /var/lib/comfyui/user/default/workflows/creative-suite \
  -type f -name '*.json' | wc -l)" -eq 54
```

Verify local model publication separately:

```bash
test -f /models/comfyui/.krea2-production-complete
test -f /models/comfyui/.krea2-flux2-klein9b-bf16-v1.complete
test -f /models/comfyui/.krea2-realism-lora-32f0436-v1.complete
test -f /models/comfyui/.minimax-h3-bf16-complete
test -f /models/comfyui/.minimax-h3-singularity-v1.3-complete

grep -Fxq 'Blackfrost-AI/Qwen3.8-27B-ABLITERATED-BF16@9d85770e5eb602322b4bceef55beda357e0bd0ca' \
  /models/Qwen3.8-27B-Blackfrost-Abliterated-BF16/.download-complete
```

The downloaders default directly to `/models` and `/models/comfyui`. During the
unprivileged initial transfer documented for this workstation, they were
explicitly redirected with `COMFYUI_MODELS_ROOT` into
`~/.local/state/creative-model-staging/`. Markers there mean only that the
redirected staging profile is complete; they do **not** satisfy these default
runtime checks until the artifacts are promoted into `/models`. Likewise, a present H3 workflow is not a claim that the
full BF16 profile has passed the qualification in Section 8.

### The recommended production shape

Do not ask one generation to invent a character, tell a complete story, preserve
continuity, perform several camera setups, and deliver a finished film. Treat the
project as a sequence of approved artifacts:

```text
story brief
  → character and visual bibles
  → separate canonical character reference images
  → screenplay
  → one scene card per clip
  → Krea storyboard/keyframe for that scene
  → one H3 clip
  → accept or regenerate that clip
  → continuity handoff to the next scene
  → edit accepted clips together
```

The unit of progress is an **accepted scene**, not a long prompt. For initial
qualification, make each H3 scene one coherent shot or beat of approximately
five seconds. A later edit can join those clips into a sequence. This gives you a
stable point at which to reject drift before it contaminates every later scene.

### Step 1 — create a small project bible

If the external story-bible-builder skill is loaded in Pi, use it to interview and
assemble this canon before asking Blackfrost Qwen for image or video prompts. Treat the
result as human-reviewed project input, not executable code. The story bible
supplies who, voice, movement, stillness, world rules, and era; the image and
cinema skills supply how each asset is framed and generated.

Create a mutable project directory outside the Nix store. For example:

```text
~/creative-projects/clockwork-city/
├── project.md
├── characters/
│   └── mara/
│       ├── character-bible.md
│       └── references/
│           ├── mara-face-front.png
│           ├── mara-face-three-quarter.png
│           ├── mara-profile.png
│           ├── mara-full-front.png
│           ├── mara-full-back.png
│           └── mara-expression-determined.png
├── locations/
│   ├── rooftop-dusk.md
│   └── references/
├── scenes/
│   ├── 010-rooftop-arrival/
│   │   ├── scene.md
│   │   ├── first-frame.png
│   │   ├── generation-record.md
│   │   └── accepted.mp4
│   └── 020-clocktower-entry/
└── edit/
    ├── concat.txt
    └── final.mp4
```

`project.md` should fix the facts that must not drift:

- logline, genre, audience, emotional arc, and target duration;
- aspect ratio, frame rate, color language, lens language, and rendering style;
- character names and relationships;
- locations and time-of-day progression;
- prohibited changes—for example no wardrobe changes, no age drift, no extra
  jewelry, no animated/cartoon rendering;
- dialogue spelling and pronunciation;
- continuity facts that survive scene boundaries.

The project bible is human-reviewed source material. Do not let a later model
silently rewrite it because a generated frame happened to look interesting.

### Step 2 — build an operational character sheet with Krea

For generation, a useful “character sheet” is primarily a **folder of separate,
high-resolution reference images**, optionally accompanied by a contact sheet
for human review. H3 gets stronger evidence from separate face, profile, and
full-body references than from one crowded grid containing many tiny views.

#### 2.1 Write the immutable character anchors

In `character-bible.md`, separate invariants from variables:

```text
Invariant identity:
- Mara Venn, 32, angular oval face, high cheekbones, narrow hazel eyes.
- Short asymmetrical black bob; one silver streak over the right temple.
- Small healed diagonal scar through the left eyebrow.
- Lean 170 cm silhouette; deliberate upright posture.

Canonical wardrobe:
- Charcoal wool flight coat ending above the knee.
- Oxidized brass clasps; dark teal lining; no logos.
- Black boots, thin burgundy gloves, brass mechanical wristwatch.

Style anchors:
- Live-action practical photography, restrained teal/amber grade.
- Fine 35 mm grain, soft halation, realistic skin texture.

Allowed variables:
- Pose, facial expression, camera angle, and dirt/wetness required by a scene.

Forbidden drift:
- No hair-length change, no missing scar, no blue eyes, no costume redesign,
  no extra people in a single-character reference.
```

Use concrete geometry, materials, colors, and asymmetrical details. Avoid vague
labels such as “beautiful cyberpunk woman”; they do not provide enough identity
constraints to detect drift.

#### 2.2 Generate and approve one canonical anchor

Open contest workflow `01 Character Face Lock - Turbo BF16 Preview`, paste the
approved Blackfrost Qwen/character-builder face-lock prompt, and iterate before attempting
outfits or action poses. The graph is fixed at 768×1024 with prompt expansion and
style LoRA disabled. Promote an approved specification through `02 Character
Face Lock - RAW BF16 Production` for the undistilled comparison. Keep the plain
black baseline top, flat gray field, shadowless light, and identity-only framing.

Generate a small candidate set, then choose **one** canonical anchor manually.
Record its exact prompt, seed, model selectors, dimensions, and output filename.
Do not average several almost-matching faces into the identity definition.

#### 2.3 Re-lock additions, then approve one full look

Open contest workflow `03 Character Addition Re-Lock - Turbo BF16 Preview` or
`04 ... RAW BF16 Production` only when a permanent identity state changes. Feed
the canonical face lock and request exactly one controlled addition:

1. hair color, length, or cut;
2. a piercing with exact position and metal;
3. a tattoo or scar with anatomical anchor, size, and orientation;
4. a default makeup-register change;
5. another change that alters how the face reads at rest.

The prompt must name the change and explicitly hold everything else. Keep the
3:4 source/output geometry, `ref_boost=1`, and 1024-pixel grounding. The accepted
result becomes a new versioned canonical lock; do not overwrite the prior state.
Use workflow `08` when three controlled expressions are needed without changing
identity.

Next use workflow `05 Character Full-Look Outfit - Turbo BF16 Preview`, then
`06 ... RAW BF16 Production`, to place the approved identity into one approved
head-to-footwear look on an independent 768×1344 target. Reject any candidate
that changes face geometry, eye color, scar side, hair parting, body silhouette,
canonical materials, species, or visual medium. A polished inconsistent image
is not a useful reference.

#### 2.4 Assemble the approved three-panel sheet

Build and approve the full outfit first with contest workflow `05` or `06`, then
open `09 Character Headless Three-Panel Sheet - RAW BF16 Production`. Paste the
single Blackfrost Qwen sheet prompt with identity and wardrobe described once and the three
panel roles explicit. Queue the graph once; one native RAW Krea pass generates
and saves the complete horizontal sheet. Reject it if the center panel
exposes the face instead of a strict rear view, if the right panel is wider than
chest-up, or if outfit construction, skin/fur tone, or identity markers disagree
across panels. For downstream H3 conditioning, prefer separate accepted plates
when possible; the sheet is primarily a compact human-review artifact.

#### 2.5 Add style, wardrobe, and location references separately

- Use the official Krea style-reference workflow for palette, texture, lighting,
  and rendering language—not as the sole identity reference.
- Use contest workflow `07 Character Outfit Transfer - Turbo BF16 Adapter` only
  when the story requires a wardrobe variant. Its local adapter order is fixed:
  Picture 1 is the character and Picture 2 is the outfit source.
- Use contest workflow `14` or `15 Character and World Scene Plate` to create a
  keyframe containing the approved character and an approved location.
- Keep identity, wardrobe, style, location, and prop images as separate files so
  each can be assigned one explicit job in an H3 R2V manifest.

Create a contact sheet for yourself if useful, but pass the original individual
images to H3. Mark only approved images as canonical; move rejected experiments
out of the reference directory.

### Step 3 — write the story and scene cards with Blackfrost Qwen

Use Blackfrost Qwen in two distinct roles:

1. **Free-form writer/director in Pi:** select
   `desktop-vllm/qwen3.8-27b-blackfrost-abliterated` to develop the story, screenplay, and scene
   breakdown interactively.
2. **Approved prompt compiler in Pi:** activate the relevant image or cinema
   skill plus the story bible, ask Blackfrost Qwen for the final standalone prompt, review
   it, then paste it into the plainly titled widget in the contest workflow.

The `Blackfrost Qwen Creative Prompt` ComfyUI node remains an optional task-shaped
alternative, but the contest graphs intentionally do not chain another enhancer
over already approved Blackfrost Qwen text. Start the Pi conversation by pasting the
approved project and character bibles, then use a request like:

```text
Act as a screenwriter and visual director. The project and character bibles
below are binding continuity constraints; do not silently alter them.

Write a 35–45 second short film as 7–9 separately generatable scene cards.
Each card must be one coherent visual beat lasting about 4–6 seconds. Across the
cards, create a clear setup, escalation, turn, climax, and final image.

For each scene output:
- scene ID and dramatic purpose;
- exact duration;
- continuity entering the scene;
- opening frame composition;
- one primary subject action;
- camera position and one camera movement;
- environment movement;
- exact dialogue, sound effects, ambience, and music cue;
- closing frame composition;
- continuity passed to the next scene;
- required character/location/prop references;
- recommended H3 mode: T2V, I2V/FL2VA, or R2V/REF2VA;
- objective acceptance checks.

Keep each card independently generatable. Do not hide several locations or major
time jumps inside one card. Return the screenplay first, then the numbered scene
cards. Do not write final H3 prompts until I approve the cards.

[PASTE PROJECT BIBLE]
[PASTE CHARACTER BIBLE]
```

Review the screenplay yourself. Check motivation, pacing, continuity, feasible
shot count, and whether every dialogue line can fit its clip. Ask Blackfrost Qwen to revise
specific cards rather than regenerating the entire story after every note.

Save each accepted card in `scenes/<id>-<slug>/scene.md`. A useful card looks
like:

```text
Scene: 020-clocktower-entry
Purpose: Mara chooses to enter despite hearing the mechanism wake.
Duration: 5 seconds / 124 frames
Mode: R2V / REF2VA
Continuity in: coat and hair wet; brass watch in left hand; dusk exterior.
Opening frame: medium rear three-quarter at the clocktower threshold.
Action: she raises the watch; inner gears answer and the door opens once.
Camera: 40 mm, slow shoulder-height push of less than one meter.
Audio: rain on stone, watch ticking, one deep gear engagement, no dialogue.
Closing frame: Mara in silhouette against warm machinery inside the doorway.
Continuity out: door open; warm light on right side of coat; watch still raised.
References: Picture 1 Mara full body; Picture 2 coat material; Picture 3 doorway.
Acceptance: face and hair match; scar side correct if visible; one door only;
no wardrobe change; watch remains in left hand; no text or watermark.
```

### Step 4 — make a storyboard or first frame for each scene

Before spending H3 sampling time, establish composition cheaply with Krea:

- use contest workflow `12` or `13` for location-only establishing frames;
- use contest workflow `14` or `15` for an approved character in an approved
  world plate;
- use contest workflow `03`–`06` for a re-lock or full-look plate while
  preserving the accepted face;
- use the Turbo-only official style-reference graph only when its trained style
  adapter is actually required.

Save the accepted frame as `first-frame.png` in that scene directory. Record the
Krea prompt and seed. The frame is a composition contract, not merely
inspiration: compare the generated H3 opening against it.

A useful production order is to finish the script and character references,
then make **all scene keyframes with Krea in one pass**. After they are approved,
clear Krea from ComfyUI and render H3 scenes. This minimizes repeated Krea ↔ H3
model swaps. If a scene needs a revised keyframe later, finish the active H3 job,
wait for an idle queue, clear memory, return to Krea, and clear again before H3.

### Step 5 — choose the H3 mode for one scene

| Need | Mode | Family | Guidance |
|---|---|---|---|
| Establishing shot with no recurring identity | T2V | FL2VA | Contest workflow `18`; text only |
| Exact opening composition or previous scene's final frame | I2V | FL2VA | Contest workflow `19`; use `20` when an exact last frame is required |
| Character identity, wardrobe, voice, motion, or references | R2V | REF2VA | Contest workflow `21`; start with Picture 1 full-look and one distinct Picture 2 role |

Prefer I2V when one approved frame carries enough continuity. Prefer R2V when
identity must survive a large pose/camera change or when audio/video references
have explicit roles. More references are not automatically better; conflicting
images make the target ambiguous and increase token and memory pressure.

If most scenes use the same family, render them consecutively to reuse the model
cache. Still queue only one scene at a time. Use the Section 8 `/free` operation
when changing FL2VA ↔ REF2VA, Krea ↔ H3, or after any OOM.

### Step 6 — compile and render exactly one scene

For each accepted scene card:

1. Open only contest workflow `18`, `19`, `20`, or `21`.
2. Confirm no unrelated output branch is active and the queue is empty.
3. Load the approved first/last frame or references in the exact titled order.
4. Paste the complete approved Blackfrost Qwen/Cinema Director prompt into the titled H3
   prompt widget. Do not run another enhancer over it.
5. Confirm the workflow family matches the prompt: FL2VA for `18`–`20`, REF2VA
   for `21`.
6. For REF2VA, keep an explicit manifest such as:

   ```text
   <Picture 1>: Mara identity and face geometry only.
   <Picture 2>: canonical coat materials and colors only.
   <Picture 3>: clocktower doorway architecture and lighting only.
   ```

7. Paste the scene card as the brief. Inspect Blackfrost Qwen's returned prompt; it must not
   contradict the scene card or renumber references.
8. Queue one 768p, approximately five-second, batch-1 generation.
9. Monitor RAM/VRAM as described in Section 8.
10. Do not queue the next scene until this scene is accepted or deliberately
    abandoned.

A fixed seed makes technical comparisons easier, but changing the prompt or
reference set changes the experiment. Preserve every attempted prompt and seed
in `generation-record.md` rather than overwriting the evidence.

### Step 7 — review continuity before moving on

Review a scene in isolation and immediately after the previously accepted scene.
Use objective checks:

- identity: face geometry, age, hair parting, scar side, body silhouette;
- wardrobe: cut, fasteners, material, color, dirt/wetness, carried props;
- space: screen direction, doorway/window positions, time of day, weather;
- action: correct hand, prop state, start pose, end pose, no duplicated limbs;
- camera: one intended move, stable horizon, no accidental cut or zoom;
- audio: exact dialogue, voice identity, sync, ambience, no unwanted music;
- output: no text, subtitle, logo, watermark, or unexplained extra person.

If it fails, regenerate **that scene only**. Change one cause at a time: prompt,
reference, seed, or mode. Do not repair identity drift by redefining the character
bible after the fact.

When a scene passes:

1. copy or link the exact MP4 to `accepted.mp4`;
2. save the final prompt, seed, model family, selector names, dimensions, frame
   count, references in order, and observed RAM/VRAM peaks;
3. update the next scene's `Continuity in` from what actually appears in the
   accepted closing frame;
4. extract the final frame if it should anchor the next I2V scene.

For example:

```bash
ffmpeg -sseof -0.1 -i accepted.mp4 -frames:v 1 -update 1 next-first-frame.png
```

Do not feed a degraded contact sheet or social-media transcode forward; use the
original accepted output or source reference.

### Step 8 — assemble only accepted scenes

Keep resolution, frame rate, codec, and audio layout consistent if you want a
stream-copy concat. Create `edit/concat.txt`:

```text
file '../scenes/010-rooftop-arrival/accepted.mp4'
file '../scenes/020-clocktower-entry/accepted.mp4'
file '../scenes/030-mechanism-wakes/accepted.mp4'
```

Then try lossless concatenation:

```bash
cd ~/creative-projects/clockwork-city/edit
ffmpeg -f concat -safe 0 -i concat.txt -c copy final.mp4
```

If stream copy rejects mismatched formats, normalize once in the final edit
rather than repeatedly transcoding scene references. Watch the assembled film
for audio discontinuities, pacing, color drift, and continuity mistakes that
were not obvious clip by clip.

### Recommended first exercise

Do not begin with a nine-scene epic. Prove the pipeline with one character and
three clips:

1. **Scene 010 — arrival:** I2V/FL2VA from a Krea rooftop keyframe; character
   walks to a locked door.
2. **Scene 020 — decision:** R2V/REF2VA with the canonical face and coat; close
   shot of the character choosing to use the watch.
3. **Scene 030 — consequence:** I2V/FL2VA from Scene 020's accepted final frame;
   the door opens and warm machinery is revealed.

Accept each scene before creating the next continuity handoff. This small test
exercises Krea identity editing, Blackfrost Qwen scene compilation, both H3 families,
`/free` family transitions, native audio, and final assembly without hiding
problems inside a long generation.

## 11. Custom-node policy

| Node pack | Assessment |
|---|---|
| Krea 2 Identity Edit | **Installed**, Apache-2.0, pinned v1.2.5 source; required for dual image/latent edit conditioning |
| ComfyUI-Krea2T-Enhancer | **Installed**, MIT, pinned to the workflow's exact commit |
| Pixaroma | **Installed**, pinned to Episode 30 commit; broad route/node surface accepted only because all seven requested workflows depend on it and the service is confined to loopback |
| ComfyUI-Manager | Mutable git/pip state outside Nix; intentionally absent |
| VideoHelperSuite | **Installed**, MIT, pinned commit; `VHS_LoadVideo`/`VHS_VideoCombine` video seams used by the Blender REF2VA and H3 motion-context workflows |
| ComfyUI-Detail-Daemon | **Installed**, MIT, pinned commit; exact sampler seam used by the Krea/FLUX workflow |
| KJNodes | **Installed**, GPL-3.0, pinned commit; exact `ColorMatch` seam used by the Krea/FLUX workflow |
| rgthree-comfy | Not installed; Episode 24's two Power LoRA nodes are deterministically converted to core `LoraLoaderModelOnly` nodes |
| IF AI Tools | Archived and dependency-heavy; the in-repo Blackfrost Qwen node is narrower and uses the existing endpoint |
| New H3 “director/turbo/cache” nodes | **Installed** as hardened Development pins (Director-V1.2/Muse bundle, unified loader, run stats, Multishot); Development evidence only — see their dedicated runbooks |

After a clean native baseline, Sage Attention is the first optional performance
experiment worth considering. KJNodes is present for color matching, but that
does not install or qualify Sage Attention. Comfy's H3 guide reports roughly 2×
speed potential with minimal quality loss, but it requires a wheel matched to
Torch/CUDA and introduces fallback paths for non-BF16/FP16 layers. Package and
benchmark it separately; do not silently fold it into the reference profile.

## 12. Security and privacy

- Port 8188 is loopback-only. Use SSH forwarding; never add a firewall rule.
- Blackfrost Qwen's key stays in a mode-0600 file and is read at execution time.
- Local Blackfrost Qwen, Krea, H3, and Music 3 prompts/references stay on the workstation.
- The ensemble project forbids partner nodes and other hosted media generation.
- Partner nodes upload prompts and media to Comfy/provider infrastructure.
  Treat faces, voices, customer assets, unreleased products, and location data
  as external disclosure.
- Comfy's proxy path does not establish Krea API Zero Data Retention. If ZDR is
  mandatory, design a direct Krea API adapter and verify the workspace policy
  instead of assuming partner-node behavior.
- Keep prepaid partner credits low; inspect usage after every production batch.
- Manually review Krea outputs before publication to satisfy the initial private
  deployment's content-filter control.
- Add AI disclosure/provenance where law or platform policy requires it.

## 13. Validation gate

Do not call the stack qualified until:

- [ ] Nix evaluation and build pass from the pinned flake.
- [ ] `comfyui.service` stays inactive after reboot, then explicit creative-profile
      activation starts it on loopback only.
- [ ] Comfy logs load Blackfrost Qwen plus all pinned Episode 24/29/30, Detail Daemon, and KJNodes dependencies with no failed imports.
- [ ] Twelve BF16 Episode 24 workflows, one Krea/FLUX Klein workflow, eight Episode 29 workflows, seven Episode 30 workflows, 21 contest-production workflows, 54 curated workflows, one full-quality Music 3 workflow, and 16 unique sample inputs are present.
- [ ] ComfyUI is exactly 0.34.0 (0.37.0 only in `comfyui-qwen21`) with frontend 1.52.7, workflow templates 0.11.66, and comfy-kitchen 0.2.35.
- [ ] Episode 24 simple, LoRA, prompt-enhancer, low-VRAM, extra-pass, and 2K graphs expose only the BF16 Krea DiT, expected standard/abliterated BF16 encoder, and pinned Qwen VAE.
- [ ] The three abliterated-encoder graphs complete the same fixed prompts as their standard counterparts; record refusal behavior, prompt adherence, quality, and peak VRAM.
- [ ] Every curated workflow parses and every required node type is registered.
- [ ] Blackfrost Qwen and Comfy are isolated to physical GPU0/GPU1 respectively.
- [ ] `creative-model-phase` accepts only `krea`, `h3-fl2va`, `h3-ref2va`, and `music3`, and refuses every prepare/release while the queue is active or pending.
- [ ] The Music 3 completion marker verifies the FP16 DiT, unpruned BF16 encoder, and full DAV against all three exact checksums.
- [ ] A fixed 30-second Music 3 qualification renders at 30 steps/CFG 1.7 with untiled decode; complete decode, duration, stereo stream, peak GPU1 VRAM, host RAM, and SHA-256 are recorded.
- [ ] A 4–15 second excerpt of the accepted Music 3 track is qualified in the local H3 REF2VA singing/audio-sync workflow; identity, mouth behavior, formation, and measured audio alignment each receive an evidence-backed verdict.
- [ ] `Krea 2 Single-View Character + Optional Realism and FLUX.2 Klein 9B
      BF16` completes at 1:1/1 MP with `ref_boost=1`, exactly one generated
      subject, no source-panel outpainting, both realism LoRAs bypassed, and
      both FLUX output nodes muted.
- [ ] `Krea 2 Three-Panel Character Sheet BF16` sends the same reference through
      semantic grounding and VAE appearance tokens, generates front, strict
      rear, and magnified face panels from an independent 1536×768 target latent,
      and saves exactly one sheet without embedding the source image.
- [ ] All four `krea2-max-quality-bf16` workflows parse and expose only RAW BF16
      for their Krea stage; T2I and RAW→Klein use 52 steps/CFG 3.5, Identity
      workflows use 20 steps/CFG 3, and no RAW graph contains Krea2T Enhancer.
- [ ] Fixed prompt/seed RAW-versus-Turbo A/B results are reviewed before calling
      RAW better for a given task.
- [ ] All 21 `contest-production-bf16` graphs parse; their direct T2I paths have
      prompt expansion and style LoRA disabled; RAW Krea graphs select RAW BF16;
      and no graph contains lower-precision selectors or mutable model links.
- [ ] Contest face lock, addition re-lock, full-look, expression set, headless
      sheet, garment repair, environment plate, character/world plate, outfit
      transfer, integrated 4 MP finish, and accepted-still finish each complete.
- [ ] Contest FL2VA first+last has two connected frame inputs, and contest H3
      T2V/FL2VA/REF2VA graphs complete only after preparing their matching family.
- [ ] Custom-ratio, character/background, and both outfit workflows complete.
- [ ] Both Episode 30 local H3 prompt workflows produce their expected schema.
- [ ] Episode 29 FFLF, last-only, two/three-reference, speech-sync, and singing-sync graphs expose only the expected BF16 family and 50-step sampler.
- [ ] H3 BF16 FL2VA T2V and one-keyframe I2V each complete at 768p/124 frames
      with Blackfrost Qwen active on GPU0; record both GPU1 VRAM and host RAM peaks.
- [ ] After the FL2VA job finishes, the idle-queue `/free` operation or a
      ComfyUI restart clears its model/cache state.
- [ ] H3 BF16 REF2VA then completes with one matched-size image at 768p/124
      frames, without either DiT co-residing, host swapping, or a GPU OOM.
- [ ] Singularity `00` and official BF16 control `02` complete with identical
      role-separated references, prompt, dimensions, seed, scheduler, shifts,
      and eight-step LoRA; identity, distant faces, hand/grip anatomy, prop
      topology, contact, smear, lighting, audio, runtime, and peak memory are
      reviewed before any per-shot preference is recorded.
- [ ] Singularity fast profile `01` is compared against `00`; visible noise or
      lost contact/identity detail prevents using the four-step result as a
      final master.
- [ ] Standard Blackfrost Qwen→Krea BF16 1K and 2K images complete.
- [ ] The Gokay realism workflow completes with only
      `krea2_realism_lora.safetensors` active at 1.0; compare the native output
      against plain Turbo, FameGrid, and UltraReal with one fixed prompt/seed,
      and review identity, skin, age, lighting, texture, and prompt adherence.
- [ ] The Krea→FLUX Klein workflow completes with only FameGrid active, saves a
      four-megapixel result, and records peak GPU1 VRAM/host RAM; repeat with
      only UltraReal active and retain the stronger result.
- [ ] Abliterated Blackfrost Qwen starts from its pinned marker, completes the same fixed
      prompt corpus, and records quality, refusal behavior, throughput, and
      effective DFlash acceptance versus standard.
- [ ] A local Krea style-reference generation completes with the BF16 DiT,
      BF16 Qwen3-VL-4B encoder, and dedicated style-reference LoRA.
- [ ] Fixed seed/prompt Krea reruns are compared for determinism.
- [ ] H3 API T2V, first/last-frame, and reference workflows each complete.
- [ ] Context IR output preserves the same reference ordering.
- [ ] H3 2K regeneration accepts the unmodified 768p source.
- [ ] No Xid, OOM, service restart, or unexpected GPU owner occurs.
- [ ] Any partner workflow remains unused for the local-only ensemble project; if separately tested for another purpose, usage/cost and remote-data handling are recorded.
- [ ] The separate H3 authorization is archived and the eight-artifact marker
      matches the pinned repository revision.

Commands:

```bash
bash tests/comfyui-creative-stack-contract.sh
./tests/test_muse_glimmer_prompt.py
./tests/test_contest_workflow_builder.py
nix eval .#nixosConfigurations.desktop.config.systemd.services.comfyui.serviceConfig.ExecStart
nix build .#nixosConfigurations.desktop.config.system.build.toplevel --dry-run

journalctl -k -b | grep -Ei 'NVRM|Xid|fallen off|AER'
journalctl -u comfyui -b --no-pager
docker inspect qwen38-27b-blackfrost-abliterated-bf16-vllm \
  --format 'status={{.State.Status}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}'
```

## 14. Stop or switch away

Stop only the creative components:

```bash
sudo systemctl stop comfyui

docker stop -t 30 qwen38-27b-blackfrost-abliterated-bf16-vllm
```

Restore the desired inference backend explicitly, for example:

```bash
DFLASH2_NATIVE_IMAGE=sha256:af311253309cebbd021d4f7cc4da695d30434182e89407818200754f0d788880 \
  bash scripts/inference/qwen38/switch-qwen38-backend-v2.sh dflash2-native
```

The Comfy state, Krea models, inputs, outputs, and workflows remain on disk.

## Sources

Sources accessed 2026-08-21–22:

- [The AI Blueprint Krea 2 + FLUX Klein workflow](https://www.youtube.com/watch?v=AvoZYzIH2Ss)
- [The AI Brief Krea 2 realism workflow video](https://www.youtube.com/watch?v=38GPmAVL3lc)
- [Gokay Krea 2 Realism LoRA](https://huggingface.co/gokaygokay/Krea-2-Realism-LoRA/tree/32f0436ac10e985134364e7555898c9f121a46ce)
- [Pinned public workflow post](https://www.patreon.com/posts/165369288)
- [Official ComfyUI FLUX.2 Klein guide](https://docs.comfy.org/tutorials/flux/flux-2-klein)
- [FLUX.2 Klein 9B repository and license](https://huggingface.co/black-forest-labs/FLUX.2-klein-9B)
- [FameGrid Standard Krea 2](https://civitai.com/models/2088956?modelVersionId=3154245)
- [UltraReal Krea 2 v2](https://civitai.com/models/2462105?modelVersionId=3182356)
- [ComfyUI Detail Daemon](https://github.com/Jonseed/ComfyUI-Detail-Daemon)
- [ComfyUI KJNodes](https://github.com/kijai/ComfyUI-KJNodes)
- [Pixaroma Episode 24 Krea 2 workflows](https://www.youtube.com/watch?v=r1D_6pcDbV8)
- [Pixaroma Episode 29 MiniMax H3 workflows](https://www.youtube.com/watch?v=267y00jaOUc)
- [Pixaroma Episode 30 video and transcript](https://www.youtube.com/watch?v=rGVf3m19yM8)
- [Pixaroma workflow index](https://workflows.pixaroma.com/)
- [Huihui Qwen3-VL-4B Abliterated](https://huggingface.co/huihui-ai/Huihui-Qwen3-VL-4B-Instruct-abliterated)
- [ComfyUI BF16 packaging](https://huggingface.co/ahmed22xa/Huihui-Qwen3-VL-4B-Instruct-abliterated-comfy)
- [Blackfrost abliterated Qwen3.8-27B Abliterated BF16](https://huggingface.co/mlasli/Blackfrost Qwen-Glimmer-30B-Abliterated-BF16)
- [Krea 2 Identity Edit nodes](https://github.com/lbouaraba/comfyui-krea2edit)
- [Krea 2 Identity Edit weights](https://huggingface.co/conradlocke/krea2-identity-edit)
- [Krea2T Enhancer](https://github.com/capitan01R/ComfyUI-Krea2T-Enhancer)
- [Pixaroma nodes](https://github.com/pixaroma/ComfyUI-Pixaroma)
- [Outfit Transfer LoRA](https://huggingface.co/AliveAi/Krea-2-Edit-Outfit-Transfer)
- [ComfyUI MiniMax H3 local workflows](https://docs.comfy.org/tutorials/video/minimax/minimax-h3)
- [ComfyUI MiniMax H3 API workflows](https://docs.comfy.org/tutorials/partner-nodes/minimax/minimax-h3)
- [ComfyUI Krea 2 local workflows](https://docs.comfy.org/tutorials/image/krea/krea-2)
- [ComfyUI Krea 2 partner nodes](https://docs.comfy.org/tutorials/partner-nodes/krea2/krea2-t2i)
- [ComfyUI partner-node security/account model](https://docs.comfy.org/tutorials/partner-nodes/overview)
- [ComfyUI 0.34.0 source](https://github.com/Comfy-Org/ComfyUI/tree/v0.34.0)
- [MiniMax Music 3 model and community license](https://github.com/MiniMax-AI/MiniMax-Music3/tree/945655064d59b98004dd70002e7eb5c8c6e11373)
- [ComfyUI MiniMax Music 3 support commit](https://github.com/Comfy-Org/ComfyUI/commit/efd4e951a00e85bd92e79f1d685427912b0dad5e)
- [ComfyUI workflow templates](https://github.com/Comfy-Org/workflow_templates)
- [Krea 2 official repository](https://github.com/krea-ai/krea-2)
- [Krea 2 prompting guide](https://github.com/krea-ai/krea-2/blob/main/docs/prompting.md)
- [Krea 2 LLM expansion prompt](https://github.com/krea-ai/krea-2/blob/main/docs/expansion.txt)
- [Krea 2 Community License](https://www.krea.ai/krea-2-licensing)
- [Comfy-Org Krea 2 artifacts](https://huggingface.co/Comfy-Org/Krea-2)
- [MiniMax H3 model card](https://huggingface.co/MiniMaxAI/MiniMax-H3)
- [MiniMax H3 license](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)
- [MiniMax H3 license Q&A](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/QA-about-License.md)
- [MiniMax H3 prompt-writing skill](https://github.com/MiniMax-AI/MiniMax-H3/tree/d21241f0a4b3acbb34c97dae47fa417b7065e438/skills/h3-prompt-writing)
- [MiniMax H3 Singularity comparison video](https://www.youtube.com/watch?v=dTYyI5TbmdM)
- [MiniMax H3 Singularity v1.3 checkpoint](https://huggingface.co/WarmBloodAban/Minimax-h3_Singularity/tree/af671d9214a6e41ab8c2f43e9f871ea56246115f)
- [LightX2V MiniMax H3 Turbo adapters](https://huggingface.co/lightx2v/Minimax-h3-Turbo/tree/3ec17a324ced54151364f24f8b5fb6bf7e26414f)
- [Krea API Zero Data Retention](https://www.krea.ai/docs/developers/zdr)

For full-fidelity H3 architecture, memory, and licensing analysis, also read
`scripts/inference/runbooks/local-ai-video-script-runbook.md`.
