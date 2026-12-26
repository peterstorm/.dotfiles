# switch-primary runbook — the desktop's primary-model switcher (2026-11-19)

`switch-primary.sh` decides and sequences which of the nine primaries serves. It holds no
engine logic: a pure decision (`primary_decide`), the shared idle gate, and each engine's own
launcher with its gates, acceptance and rollback. Run from any machine — off desktop it re-runs
itself there over ssh.

```bash
~/.dotfiles/scripts/inference/switch-primary.sh [toggle|PRIMARY|status]
# PRIMARY: deepseek, deepseek-1214, warmind, duo, duo-warmind, nano, nano-warmind, glimmer or glimmer-warmind
```

## The primaries

Six containers, nine primaries ([INDEX.md](../INDEX.md) has the launchers and pins):

| primary | served id | engine | cards |
|---|---|---|---|
| deepseek | `deepseek-v4.1-flash-1214-trellismx-tp2` | Flare 0.7.5 | both |
| deepseek-1214 | `deepseek-v4.1-flash-1214-native` | ds4-native | both |
| warmind | `warmind-1214-native` | ds4-native, the same launcher with `WEIGHTS=warmind` | both |
| duo | `deepseek-v4.1-flash-1214-duo-tp2` | Flare 0.7.9 | both |
| duo-warmind | `warmind-1214-duo-tp2` on :8002 | the `duo` container, through `warmind-duo-proxy` | both |
| nano | `nemochonk-nano-95b-duo-tp1` | Flare 0.7.9 | GPU 0 |
| nano-warmind | `warmind-nano-95b-duo-tp1` on :8002 | the `nano` container, through `warmind-duo-proxy` | GPU 0 |
| glimmer | `muse-glimmer-1.5-30b-duo-tp1` | Flare 0.7.9 | GPU 0 |
| glimmer-warmind | `warmind-glimmer-30b-duo-tp1` on :8002 | the `glimmer` container, through `warmind-duo-proxy` | GPU 0 |

A Flare primary always starts at its run script's defaults with `PCIE_PERF_CHECK=bypass`:
`switch-primary.sh` clears every knob the run script reads. Retired names (`glm`, `uncensored`, the
GLM-5.3 full three, `trellis`) are refused as unknown requests.

## The decision (`primary_decide`, pure, unit-tested)

- `toggle` **stays on the engine that serves and flips stock ↔ uncensored** (`counterpart_of`;
  operator choice, 2026-11-19). The pairs are an involution, so two toggles return where they began;
  a primary has a counterpart exactly when its engine serves both builds of its model in separate
  containers:
  - deepseek-1214 ↔ **warmind** (ds4-native; stop, wait for the GPUs, relaunch with the other WEIGHTS)
  - deepseek has **none** (Flare serves only the stock TrellisMX package): a toggle while it serves
    is an error that names the primaries, never a guess
  - a DUO pair (duo, nano or glimmer with its `-warmind`) is one container serving both, so there is nothing
    to toggle on desktop: refused, naming the pair. Which of the two a client uses is the client's
    state, and Pi's `/switch` resolves it from the session's model
  - crossing engines is always a named request (`… nano`, `… warmind`, …)
  - nothing active → bring back whichever primary stopped **last** (from the containers'
    `FinishedAt`; a DUO container counts as its stock primary); with no history, error.
- Named requests: `noop:<p>` when already active, or when its DUO container already serves, else `start:<p>`.
- Error states (fail closed): more than one primary running; an unrecognised container holding a
  GPU; unknown request. Container inspection failures abort rather than guess.

## The sequence

1. **Read active** from the containers themselves (which one runs, not its labels).
2. Flare targets (deepseek, duo, nano, glimmer and the WARMIND sides): their switcher does everything itself
   (its own idle gate, quiesce, acceptance, rollback), through `shared/hyperflare-switch.sh`. A DUO
   whose switcher is missing is refused before anything stops.
   A two-card target, Flare or ds4-native, fails its preflight while either ComfyUI unit runs on GPU 1,
   so nano or glimmer keeps serving beside it: stop the unit first.
3. ds4-native targets (deepseek-1214, warmind): preflight, then the **idle endpoint** (only when
   something is running), stop the active primary with its own launcher, wait for both GPUs ≤1024 MiB
   (`GPU_FREE_TIMEOUT_SECONDS`, 90 s default, numeric `nvidia-smi` readings only — a failed reading keeps
   polling rather than comparing empty as 0), then launch.
4. **Rollback:** if the GPU wait or the start fails, the previous primary is restored with its own
   launcher; if that fails too, nothing serves and the error says so.
5. **Report:** `PRIMARY: <p> (<served id> on :<port>)` + the matching `pi --model <provider>/<id>`
   line — pi's `/switch` parses exactly this. Every engine answers any model id, so a session
   pinned to the previous id keeps working with that entry's limits until its next turn.

## Operations

- `status` — what serves now and what a toggle would do; harmless anywhere.
- A cutover needs :8000 idle; long-running agent turns are the thing to wait out (the idle gate
  blocks, it does not kill).
- After a switch, the new primary's container is `restart=unless-stopped` (each launcher promotes
  only after acceptance) — it comes back with Docker at boot until stopped by name.
- The unit test (`tests/switch-primary-unit.sh`) stubs the effects and pins `primary_decide`'s
  full input→output table; change the toggle matrix there first, then the script.
- The toggle pairs (`counterpart_of`) are an operator choice recorded in the script; changing them
  is a runbook+script+test same-commit change.

## History

- 2026-11-14: four primaries established (native engine replaces the Maya EXL3 profile as the
  ds41 side; Hyperflare v16 replaces the vLLM exl3 line on the GLM side).
- 2026-11-15: `uncensored` variant added to the Hyperflare switcher (dealignai build converted to
  v16 storage).
- 2026-11-16: warmind→uncensored toggle edge fixed (operator choice).
- 2026-11-19: toggle no longer crosses engines: it flips each model between its stock release and
  its uncensored build (glm ↔ uncensored, deepseek ↔ warmind). `GLM_TOGGLE_TARGET` and
  `primary_decide`'s fourth argument removed (operator choice).
- 2026-11-21: fifth primary `glm-native` (GLM-5.3 full on ds4-native's GLM engine), no toggle
  counterpart; its container `glm53-native` joined the profile catalog, so the Hyperflare switcher
  quiesces and restores it like any profile. Its cyber Backbone (`glm-5.3-cyber-native`) is
  read as a foreign profile.
- 2026-11-21: seven primaries. GLM-5.3 full gained zai's stock Backbone: `glm-native` now serves
  it (`glm-5.3-native`), the uncensored Backbone became `uncensored-native` (served id unchanged)
  and toggles with it, and the cyber one became `cyber-native` (no counterpart). `is_primary` and
  `weights_of_primary` keep the list and the dispatch in one place each (operator choice: "cyber,
  uncensored and normal glm available").
- 2026-12-01: `glm` and `uncensored` moved from v16 (the AzallazA fork) to v17 (upstream
  Hyperflare v0.5.0, pipelined prefill, host embedding): prefill +18–20 %, c8 decode +14 %, KV
  +4.6 % (v17 runbook, "Results"). Served ids `…-tp2-v17` and `…-tp2-v17-uncensored`; the
  dispatch fixes `PREFILL` and `PCIE_PERF_CHECK` beside `VARIANT`. v16's containers stay in the
  catalog as the rollback (operator choice: "both versions should be v17 and switchable in
  /switch in pi").
- 2026-12-08: `glm` and `uncensored` moved from v17 to v18 (Hyperflare v0.7.2, every core exported
  with the NVFP4 MTP draft quantization): decode +9 / +6 / +2 % at c1 / c4 / c8, cold prefill
  −9 to −12 %, KV +2 % (v18 runbook, "Measured"). Served ids `…-tp2-v18` and `…-tp2-v18-uncensored`;
  v17's containers stay in the catalog as the rollback (operator choice: "promote").
- 2026-12-08: the three GLM-5.3 full primaries (`glm-native`, `uncensored-native`, `cyber-native`)
  were retired with their model stores (operator: "we don't need any of it"). Gone with them:
  `weights_of_primary`, the glm53-native launcher and runbook, its container in the profile
  catalog, its three catalog ids and the Pi `glm-native-compaction` extension. The unit test keeps
  the retired names in its request, active and last loops, so they stay provably unrequestable,
  never resumed and never dispatched.
- 2026-12-13: fifth primary `trellis`, DeepSeek-V4.1-Flash-1017 TrellisMX 2.35 bpw on Flare 0.7.4
  (container `ds41-flash-trellismx-tp2`, a third engine). No toggle counterpart, so toggling from
  it is an error; it starts through its own switcher with every run-script knob cleared and
  `PCIE_PERF_CHECK=bypass`. 8 slots (`MAX_CONCURRENCY`, of the core's 16), 6,975,872 KV tokens,
  and Pi's catalog caps the context at 400K of the engine's 1,048,576 (operator choices: "add it
  please", "8 conc", "set the kv cap at 400k instead of 1m").
- 2026-12-15: sixth primary `deepseek-1214`, DeepSeek-V4.1-Flash-1214 on ds4-native in its own
  container `ds41-1214-native` (not a WEIGHTS of the 1017 launcher: everything it serves is built
  from 1214's own Checkpoint). It takes the ds4-native path (idle gate, stop, wait for the GPUs,
  launch, roll back); `primary_of_container` fixes it by container, not label. No toggle
  counterpart (WARMIND is a 1017 derivative), so toggling from it is an error. 262,144-token
  context, 4 Lanes, like the 1017 profile.
- 2026-12-16: every 1017 primary retired with its weights; `deepseek` is 1214's TrellisMX package.
- 2026-12-17: `warmind` returned as WARMIND-1214 on ds4-native, the counterpart of `deepseek-1214`.
- 2026-12-19: `duo` and `duo-warmind`, one container on two ports (DUO runbook).
- 2026-12-26: `nano` and `nano-warmind`, a second DUO pair, on GPU 0 alone. `glm` and `uncensored` retired
  with every GLM-5.3 weight, image and script (operator: "we dont need it anymore").
- 2026-12-26: `glimmer` and `glimmer-warmind`, a third DUO pair, on GPU 0 alone like Nano's.
