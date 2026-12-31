# scripts/inference

Deployment scripts for the workstation's GPU inference endpoints. All of them run
on `desktop` (the two-RTX-PRO-6000 box), never on this dev machine. The runbooks
in `runbooks/` are the source of truth for rationale; the contract tests in
`tests/` are the source of truth for the pins. [INDEX.md](INDEX.md) maps primaries,
launchers, runbooks and contracts; retired runbooks live in `runbooks/archive/`.

**Primaries.** Pi offers nine local models, listed with their pins in
[INDEX.md](INDEX.md): DeepSeek-V4.1-Flash-1214 as BVT v4.1 2.54 bpw megakernel on Flare 0.8.0 (`deepseek`),
on ds4-native (`deepseek-1214`, and `warmind` with jcartu's Backbone) and as the
WARMIND-1214 DUO on Flare (`duo`, Pi's default, and `duo-warmind`: one container), and NemoChonk Nano-95B as a DUO
on one GPU (`nano`, `nano-warmind`: one container), and Muse Glimmer 1.5 30B the same way
(`glimmer`, `glimmer-warmind`). Retired with their weights: GLM-5.3 full on
2026-12-08, DeepSeek-V4.1-Flash-1017 on 2026-12-16 and GLM-5.3 Flash on 2026-12-26.
Switch between them with `switch-primary.sh [toggle|PRIMARY|status]`
from any machine: a pure decision (`primary_decide`, `tests/switch-primary-unit.sh`)
over the live containers, the shared idle gate (`tests/inference-idle-gate-unit.sh`: it
waits for the engine to drain, then refuses if it will not), then each engine's own
launcher with its gates, acceptance and rollback. Every other profile below stays
launchable but is not in Pi's catalog.

Layout (by model, then by role):

```
qwen38/    Qwen3.8 profiles: 27B BF16 downloaders and launchers, DSpark,
           locally validated DFlash2, digest-pinned official SGLang/vLLM v2
           profiles, and a vLLM TP1/BF16-KV v3 profile pinned to physical GPU0
           so physical GPU1 remains available to ComfyUI. The isolated
           Flash-Next FP8 TP2 profile offloads its 51.2B N-gram embedding to
           host RAM and uses a hash-gated exact-top-k3 overlay because the stock
           family-12 QSA kernel is non-deterministic. Existing 27B launchers remain validated rollback pins.
deepseek/  DeepSeek-V4-Flash-0731 r18 rollback plus the source-guarded
           DeepSeek-V4-Flash-Vision-Exp r21 overlay, downloader, launcher,
           transactional switcher, and target/fixed-K6 qualification probes;
           ds41-1017-native/ (warmind and the 1017 deepseek, retired 2026-12-16 with their
           weights; its Maya patch still serves 1214);
           ds41-1214-native/, the deepseek-1214 primary: DeepSeek-V4.1-Flash-1214 on
           ds4-native built from its own released Checkpoint (downloader, build,
           launcher); and
           ds41-trellismx/, the TrellisMX Flare scripts (Local Inference Lab's signed
           2.35 bpw package and the image build) behind every Flare profile, chosen by
           select-pins.sh: 1017's (retired 2026-12-16 with its weights) and, through
           their own wrappers, ds41-1214-trellismx/ (the deepseek primary),
           ds41-1214-duo/ (duo, duo-warmind), mistral/nemochonk-nano-duo/ and
           meta/muse-glimmer-duo/.
meta/      muse-glimmer-duo/, the glimmer and glimmer-warmind primaries, built as mistral/'s.
mistral/   nemochonk-nano-duo/, the nano and nano-warmind primaries: pins, manifest and
           wrappers over deepseek/ds41-trellismx/'s scripts, on GPU 0 alone.
shared/    Components more than one profile uses: the credential helper every
           launcher sources, the Flare switch transaction and workstation gates
           (hyperflare-*.sh), the DUO steering proxy, the secret-safe SGLang entrypoint, GPU telemetry
           recording, throughput probing, the durable vLLM/SGLang/ds4-native/
           Hyperflare stats recorder, the wall-socket power recorder, the stats
           page (vllm-stats-page.py + stats-page/), and the ds4-native and Hyperflare
           Prometheus bridges (systemd units in machines/desktop/default.nix).
runbooks/  The dated runbook per profile (rationale, measurements, history);
           archive/ holds superseded versions and dated research/plan notes.
           INDEX.md is the primaries table and the map.
```

Conventions:

- Every launcher sources `shared/inference-api-key.sh` (via
  `$SCRIPT_DIR/../shared/inference-api-key.sh`) and never puts the API key in
  Docker arguments or the environment it inherits.
- A variant is not shippable until its runbook exists in the same commit:
  new launcher + new contract test + new (or updated) runbook in
  `runbooks/`, named `<profile>-runbook-<yyyy-mm-dd>.md`.
- Launchers fail closed: checkpoint pins, GPU power caps, port conflicts, and
  display-manager state are checked before anything is stopped or started.
- Monitoring never sits on the inference hot path. Engines expose Prometheus
  counters; `vllm-stats-record.py` turns per-interval deltas into the durable
  ledger, and `ds4-native-metrics.py` reads Maya's `/metrics` on :8000 when
  scraped (one read shared by the scrapes of the same second, so the switchers'
  idle gate always sees the engine as it is) and re-exposes it model-labelled on
  :8010. `hyperflare-metrics.py` does the
  same for Hyperflare on :8011, statelessly per scrape, adding the model label
  and the prefix-reuse tokens Hyperflare's prefill counter leaves out. None of
  them writes to an engine's stdin or asks it to compute anything, so prefill
  and decode are unaffected.
  The bridge takes DSpark acceptance from the engine's live STAT kept/verified
  ratio because the pinned Maya copy omits per-request draft counts from its
  history rows.
- Image and model revisions are pinned by digest/rev and asserted by the
  `tests/*-contract.sh` static contracts — change a pin and its contract in
  the same commit. Derived images additionally prove their pinned official-base
  rootfs prefix, exact overlay/config digest, and required runtime source markers.
- Qwen3.8 Flash-Next is experimental until its open-PR vLLM image, PLE RAM
  offload, TP2 capacity, multimodal, context, MTP, and soak gates pass.
- DS4 r18 remains the text-only rollback for the qualified r21 Vision candidate.
