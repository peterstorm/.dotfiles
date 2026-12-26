# WARMIND DUO: stock and WARMIND from one Flare server, switched without a reload (2026-12-18)

Status: **done; the package is jcartu's DUO v4.0 (PAIR8K 2.60 bpw) since 2026-12-25** (the 2.65 bpw v2.1
served from 2026-12-19). What serves now: `scripts/inference/runbooks/ds41-1214-duo-flare-runbook-2026-12-19.md`.
The rest of this file is the plan as written on 2026-12-18. Target then: jcartu's `WARMIND-1214-TrellisMX-2.60bpw-DUO-FLARE-gb202`
("2.60 bpw DUO v2.1 Core"), linked from the `WARMIND-1214-DUO-FLARE-gb202` card but answering 401 on
the Hub on 2026-12-18 (private, or not uploaded yet). When it lands it becomes the main model,
replacing both `deepseek` (1214 TrellisMX core v4 QAD) and the native `warmind` (ds4-native,
`WEIGHTS=warmind`).

## Why

Today stock 1214 and WARMIND-1214 are two containers: `deepseek-1214` ↔ `warmind` swap through
the full switch transaction (idle gate, stop, launch at restart=no, decode check, promote,
rollback), reloading hundreds of GiB each time. A DUO core serves both from one set of weights:
`core_parameters.steering_scale` 0.0 (the default, bit-exact stock) or 1.0 (WARMIND) per request.
Switching models then reloads nothing, and Pi and ARTEX can each use a different model at once.

Neither client can send `core_parameters`: ARTEX's synced profile carries a model id and a
base_url, Pi a provider and a model id. A proxy has to add the parameter. (That is exactly why the
2.35 bpw DUO was dropped in PR #81: ARTEX could not steer it. The proxy removes that objection.)

## What is on the Hub (2026-12-18)

| Repo | State | Use here |
|---|---|---|
| `WARMIND-1214-TrellisMX-2.35bpw-DUO-FLARE-gb202` @ `0637088a` (v2.0) | public; its profile was dropped in PR #81, never downloaded | core v3 weights (119/142 files byte-identical to v3), predates the v4 QAD stock release by ~2 h. Not worth adopting: it regresses the stock side from KLD ~0.10 to ~0.13. |
| `WARMIND-1214-TrellisMX-2.60bpw-DUO-FLARE-gb202` (v2.1) | 401 | **the target** |
| `WARMIND-1214-DUO-FLARE-gb202` @ `6d867b4a` (CSF v2.1) | public | TP3/TP4 only (465 GiB per deployment): not for the 2-GPU desktop |

## Design: two ports, one container

```
Pi / ARTEX ──► :8000  Flare DUO  (ds41-1214-flash-duo-tp2)      duo          deepseek-v4.1-flash-1214-duo-tp2
          └──► :8002  warmind-duo-proxy ──► :8000                duo-warmind  warmind-1214-duo-tp2
```

Two ports rather than one port with two model ids, because Pi's routing requires a provider's
`/v1/models` to list exactly one model (`pi/extensions/model-routing/served.ts`, `servedModelId`).
Each port lists one id, so that invariant holds unchanged.

### The proxy

`scripts/inference/deepseek/ds41-1214-duo/warmind_duo_proxy.py` (now `scripts/inference/shared/`), modelled on jcartu's
`serve/scale_proxy.py` (`jcartu/WARMIND@d162906f`, stdlib only): adds
`core_parameters.steering_scale` to POSTs on `/v1/chat/completions`, `/v1/completions`,
`/v1/responses` and `/v1/messages` unless the caller set it, streams SSE through, passes
`Authorization` on (Flare keeps checking the key). Ours differs on purpose:

1. **503 unless :8000 is DUO.** Upstream forwards to whatever serves: after `/switch glm` its port
   would answer from GLM, unsteered, as "WARMIND". Ours checks `GET /v1/models` with the caller's
   own key on every request (no cache: a cached verdict outlived a switch, review 2026-12-18);
   401/403 pass through.
2. **400 on a body it cannot steer.** Upstream forwards it unchanged: a silent *stock* answer.
3. **Port 8002, all interfaces.** 8001 is Muse's; ARTEX (homelab k3s) and Pi reach the desktop over
   the LAN. ARTEX's pod has no NetworkPolicy and `192.168.0.0/24` is in its NO_PROXY, so only the
   desktop firewall needed the port.
4. **Its own model id.** `/v1/models` on :8002 lists `warmind-1214-duo-tp2`; requests naming it are
   rewritten to the served id.
5. **A stream cut upstream says so.** It is logged, and the stream ends with an SSE error event,
   so a truncated answer is not mistaken for a complete one.

Not `serve/warmind_gateway.py`: 2,350 lines plus aiohttp; its `warmind-auto` mode runs a second
judge request on the GPU and inserts escalation markers into the output. Revisit if "WARMIND only
when stock refuses" is ever wanted.

### Switching

`duo` and `duo-warmind` are two primaries on one container. In `switch-primary.sh` a request whose
container already serves is a no-op, so moving between them touches nothing on desktop; only the
client moves (Pi's model, ARTEX's `desktop-primary` profile, whose `base_url` comes from the
primary's provider: `desktop-vllm` :8000 or `desktop-warmind` :8002). Desktop cannot know which of
the two a client uses, so the script refuses `toggle` on DUO. Pi's `/switch` resolves it for a
session on a DUO model: it runs `status` first and names the other DUO model only while the DUO
container serves; a stale DUO session gets plain toggle, so toggling never starts DUO
(`resolveToggle`). `status` checks ARTEX against the session's DUO model.
Both share the container's 8 Flare slots (`ENGINE_OF` → `flare`).

## Steps

1. ✅ **Proxy** + `tests/warmind-duo-proxy-unit.py` (pure core by table and randomized tests,
   end to end against a mock Flare) and flake check `warmind-duo-proxy`.
2. ✅ **NixOS** — `machines/desktop/warmind-duo-proxy.nix`: `warmind-duo-proxy.service`,
   `DynamicUser`, full hardening, `Restart=always`, always up (it 503s until DUO serves); 8002 in
   `allowedTCPPorts`; not in `VLLM_METRICS_URLS` (`/metrics` passes through: double count).
   Verified 2026-12-18 as a transient unit with the same hardening against the live `deepseek`
   primary: starts, passes Flare's 401 through, answers 503 naming what :8000 serves. **Not yet
   applied** (needs `./system-apply.sh` after merge).
3. ✅ **Primaries** — `switch-primary.sh` (`duo`, `duo-warmind`, `container_of_primary`,
   `port_of_primary`, `provider_of_primary`, DUO preflight that refuses before anything stops while
   the DUO switcher is absent), catalog entry `ds41-1214-flash-duo-tp2`,
   `tests/switch-primary-unit.sh` (incl. the proxy's ids and port agreeing with the script). Pi:
   `switch.ts` (`PROVIDER_OF`, `DUO_SERVED`, report on any port, toggle/status resolution,
   per-provider probe and select), `artex-http.ts` (the primary's own provider's baseUrl and
   key), `artex.ts` (`ENGINE_OF`), the `primary-switch` tests. All pass as of 2026-12-18.
4. ✅ **Pi catalog** — `desktop-vllm/deepseek-v4.1-flash-1214-duo-tp2`, provider `desktop-warmind`
   (`http://192.168.0.80:8002/v1`, same key) with `warmind-1214-duo-tp2`; `desktop-warmind/*` is in
   routing's `local` class (a WARMIND session's children inherit it).
   The work Mac reaches desktop only through `vllm-forward`, which has carried :8002 too since
   2026-12-26 (over ssh, so no second Access hostname; `lib/vllm-forward.nix`).
5. **Package** — when the 2.60 bpw DUO is public:
   - pins: `deepseek/ds41-1214-duo/pins.sh` sourcing the 1017 pins like 1214's (repo, revision,
     `package.manifest` from the Hub listing, sizes, core sha, publisher key, runtime image — check
     whether non-DCP TP2 runs on stock `flare:0.7.5` or needs `0.7.5-lil-dcp`, and the card's env),
     with `TRELLISMX_CONTAINER=ds41-1214-flash-duo-tp2` and
     `TRELLISMX_SERVED=deepseek-v4.1-flash-1214-duo-tp2` (the proxy and switcher already use these);
   - `select-pins.sh`: a `duo` case; run and switch wrappers `run-ds41-1214-duo.sh`,
     `switch-ds41-1214-duo.sh` (`TRELLISMX_PROFILE=duo`) — the switch wrapper's existence is what
     lifts the preflight refusal;
   - dataset: **create it first, then declare it** in `disks.nix` — PR #81: declaring a dataset that
     only a manual step creates put an unmountable fstab entry and dropped desktop to the emergency
     shell. Seed from `trellismx-1214` (ZFS clone) if the closures overlap;
   - download, `--preflight` (first trust-pin check), contract test, runbook;
   - confirm it fits TP2 at the current context and slot settings (2.60 bpw is larger than 2.35)
     and set the catalog's context window from the card (400K for now).
6. **Verify** (temperature 0, fixed seed, headless):
   - :8002 with no parameter ≡ :8000 with `steering_scale: 1.0` (the proxy adds it);
   - :8002 with explicit `0.0` ≡ :8000 with no parameter (a caller's own value wins);
   - a stock-refused probe answers differently on the two ports;
   - `/switch duo` ↔ `/switch duo-warmind` ↔ toggle in Pi: instant, ARTEX's profile follows;
   - with :8000 switched to another primary, :8002 answers 503;
   - paired decode bench against today's `deepseek` (core v4 QAD) at both scales.
7. **Retire** — once it holds: the `deepseek` TrellisMX v4 profile and the native `warmind`
   (container `ds41-1214-warmind-native`, Backbone under `/models/ds41/native-1214/warmind/`).
   Consider renaming `duo`/`duo-warmind` to `deepseek`/`warmind` then. Update `INDEX.md`, the
   runbook, and the memory notes.

## Open

- Whether `deepseek-1214` (native, stock) stays as a fallback after step 7.
- Whether the 2.60 bpw core is TrellisMX-QAD-class (KLD vs native 1214) — read the card on release.
- WARMIND on the work Mac (a second Access hostname for :8002).
