# Pi Agent Configuration

This directory contains the pi coding agent configuration managed by home-manager. Files here are symlinked to `~/.pi/agent/` at activation time.

## Directory Structure

```
pi/
├── agents/           # Generic agents this repo owns (→ linked per file)
├── extensions/       # Custom extensions (→ ~/.pi/agent/extensions/)
│   ├── creative-project-scope/ # Trusted ~/dev/creative subtree resources
│   ├── monitor/      # Background monitors whose completion wakes the session
│   ├── model-routing/ # Pure child-model routing policy
│   ├── nvim-relay/   # Socket relay.nvim ships Neovim selections into; replies back out
│   ├── subagent/     # Generic subagent tool with skill injection
│   ├── global-instructions.ts  # Standalone extension
│   └── reload-runtime.ts       # LLM-callable parent-session reload with auto-continue
├── prompts/          # Prompt templates (→ ~/.pi/agent/prompts/)
├── skills/           # Global skills this repo owns (→ linked per skill dir)
│   └── impeccable/   # Impeccable design skill, pi-flavored v4.0.4 release
├── project-skills/   # Reviewed skills installed only into named projects
│   └── creative/     # Cinema skills → ~/dev/creative/.pi/skills/
├── models.json       # Custom providers/models (→ ~/.pi/agent/models.json)
├── model-routing.json # Local/cloud child routing policy (symlinked)
├── settings.json     # Pi settings (copied, not symlinked — mutable at runtime)
└── README.md         # This file
```

## How It Works

The nix home-manager module at `roles/home-manager/core-apps/pi/default.nix`:

1. **Extensions/Prompts**: directory-level symlinks:
   ```
   ~/.pi/agent/extensions → ~/.dotfiles/pi/extensions
   ~/.pi/agent/prompts    → ~/.dotfiles/pi/prompts
   ```
2. **Agents**: `~/.pi/agent/agents` is a **real directory**, populated at
   activation from two sources — see "Agents" below.
3. **Models**: Symlinks `~/.pi/agent/models.json` to the tracked custom-model catalog.
4. **Model routing**: Symlinks `~/.pi/agent/model-routing.json` to the tracked
   model classification/default policy.
5. **Skills**: `~/.pi/agent/skills` is a **real directory** (like `agents` — pi
   discovers skills there recursively, and other tools may add their own). Each
   skill under `pi/skills/` is linked per-directory:
   ```
   ~/.pi/agent/skills/impeccable → ~/.dotfiles/pi/skills/impeccable
   ```
   Drop a new skill directory (with a `SKILL.md`) into `pi/skills/` and it
   appears on the next activation — no rebuild. Stale links to removed skills
   are pruned.
6. **Creative project resources**: links four reviewed archive skills, MiniMax's
   revision-pinned official music-caption and H3 prompt-writing skills, and
   thirteen MIT-licensed authored production skills into `~/dev/creative/.pi/skills/`
   through Home Manager. The same project receives a revision-pinned MCP adapter
   setting and an allowlisted Blender MCP config. The global
   `creative-project-scope` extension exposes those resources only when the
   canonical cwd is `~/dev/creative` or a descendant; siblings and symlink escapes
   remain excluded.
7. **Settings**: Copies `settings.json` on activation (preserves `lastChangelogVersion`).

### Global skills (`pi/skills`)

`impeccable/` is the pi-compiled flavor of the [Impeccable design skill](https://github.com/pbakaus/impeccable)
(skill v4.0.4, Apache-2.0), vendored from the official release bundle served by
`npx impeccable install` — byte-identical to the upstream `skill-v4.0.4` tag's
`.pi/skills/impeccable`. To update: re-run the official installer in a sandboxed
HOME (`HOME=$(mktemp -d) npx -y impeccable@latest install --providers=pi --scope=global -y`)
and copy the resulting `~/.pi/agent/skills/impeccable` over `pi/skills/impeccable`,
keeping the vendored tree at the released tag rather than repo-main WIP.
Use it from pi as `/skill:impeccable` or just ask for a design pass.

### Creative project skills (`pi/project-skills/creative`)

The user-supplied, documentation-only cinema package has no bundled redistribution
license, so its text is not committed to this public repository. Nix fetches the
public Dropbox archive at the immutable archive hash recorded in
`pi/project-skills/creative/provenance.json`, then verifies every extracted file
against its own SHA-256 before Home Manager installs these third-party project-local
skills:

- `banana-pro-director-30`
- `character-builder`
- `cinema-director`
- `story-bible-builder` and its three relative reference documents

Nix also fetches MiniMax's official `music-caption-rewriter` and
`h3-prompt-writing` skills from exact MiniMax-Music3 and MiniMax-H3 revisions
and source hashes in the provenance file, including their relative assets under
the applicable upstream community licenses.

The repository owns thirteen MIT-licensed companion skills:

- `action-physics-production` — support, force, contact order, momentum,
  conditioning strategy, proof coverage, and sampled-frame action QA;
- `blender-previz` — MCP-assisted minimal camera, spacing, contact, and mechanism
  previsualization with contact-sheet gates and a model-agnostic blocking-video
  carrier handoff;
- `blocking-continuity` — normalized staging, screen direction, map qualification,
  and fail-closed spatial QA;
- `ensemble-action-production` — local-only Krea 2, MiniMax Music 3, and MiniMax H3
  production orchestration;
- `h3-prompt-distillation` — constraint ledger, channel allocation, and distillation
  of multi-skill shot contracts to H3's response budget before official formatting;
- `human-motion-realism-production` — evidence-informed gaze, blink, breathing,
  support, gesture, fidget, response-latency, and dense sampled-frame QA;
- `identity-realism-production` — mandatory Krea/Klein face A/B qualification and
  accepted high-fidelity identity handoff to production H3;
- `krea2-cinematic-still-production` — explicit asset modes, reference-role routing,
  physical camera contracts, photographic material direction, and fail-closed Krea still QA;
- `location-world-production` — location canon, personless plates, light contracts,
  look bible, ambient motion, and set-state continuity;
- `performance-direction` — playable actor and listener work with sampled-frame QA;
- `prop-continuity` — prop scale, mating geometry, action coverage, and semantic QA;
- `synthetic-voice-production` — immutable original VoiceAnchors, dialogue cloning,
  stem-safe singing conversion, versioning, and listening acceptance;
- `wardrobe-asset-production` — approved front/rear/detail packages, serialized
  lineage, immutable versions, and visible construction evidence.

These authored skills adapt model-agnostic production lessons without modifying or
republishing the unlicensed archive or uploaded reference text.

Start Pi at the root or in any project below it:

```bash
cd ~/dev/creative/productions/<project>
pi
```

Pi requires an applicable project-trust decision before the scoped extension
contributes skills or initializes MCP. Approve the creative root/parent trust only
after verifying the canonical path; use `/trust` if it should persist, then restart
Pi as instructed. The project-local package is
`nicobailon/pi-mcp-adapter@ff234b862359e722bf4dc1c99cde62278d4b8eb3`; its
Blender server launches lazily through `ssh desktop` and exposes only scene/object
inspection, viewport screenshots, and approval-gated code execution. Starting Pi
outside the canonical creative subtree does not discover these eighteen skills or
load Blender MCP. Pi's native `.pi/skills` lookup remains cwd-local in the pinned
runtime; `creative-project-scope` supplies the root skill path to trusted descendant
sessions and initializes the adapter with the root `.mcp.json`.

### Why Directory Symlinks?

Using a single symlink per directory (instead of per-file) means:
- **Adding new files needs no rebuild** — just create the file in the dotfiles repo
- **Edits are live immediately** — no `home-manager switch` needed
- **Removing files just works** — delete from repo, done
- **`home-manager switch` only needed** when the nix module itself changes

`agents/` is the exception, because it is not purely source — Loom generates
into it.

### monitor: background watches that wake the session (`extensions/monitor/`)

Long-running waits (a CI run, a build, a deploy, a file that eventually appears) must not
hold the turn: the `monitor` tool spawns the command under bash and returns immediately, so
the session stays interactive. When the command exits, the extension injects a message with
the exit code and the last 4 KB of output — steering the current turn or triggering one if
the session is idle — so the model can act on a green (or red) run without anyone watching
the terminal. The footer shows the running count (`ctx.ui.setStatus`); `/monitors` lists
every monitor on record and `/monitors cancel <name>` kills one; `monitor_cancel` is the
equivalent model-callable tool. Up to 8 monitors run at once.

The session journal is the durable state, so monitors survive `/reload` and session resume:
the tool journals a `monitor` entry carrying the full spec (pid, log and exit-code sidecar
paths) when it spawns, and each new extension instance re-adopts unfinished monitors at
`session_start` — polling live pids and verifying each against the monitor's argv marker
before trusting it (a recycled pid is classified as ended while pi was away, never
adopted; the `ChildProcess` handle died with the old instance, so the command's exit code
is recovered from the sidecar the spawn wrapper writes), and completing dead ones as
"ended while pi was not watching". Children deliberately outlive
`session_shutdown`: a CI watch surviving a session switch is the point, and the journal is
what makes that safe. The pure decision surface (journal projection, total parsing, tail
extraction, message formats) lives in `extensions/monitor/state.ts`; the shell owns
processes, files, timers and message injection.

Contracts: `pi/tests/monitor.test.ts` (unit), `pi/tests/monitor-regression.test.ts`
(repair pins for the pid-identity and process-tree-cancel criticals),
`pi/tests/monitor-spawn-failure.test.ts` (the spawn-failure completion arm),
`pi/tests/monitor-e2e.test.ts` (SDK
end-to-end against a fake model server, including the reload re-adoption and missed-completion
paths) and `tests/pi-monitor-contract.sh` (deployed CLI binary; a fast command's completion
lands mid-turn and is asserted through to the final assistant stop — long-running completions
after teardown are the SDK contract's subject, mirroring the reload carve-out).

### nvim-relay: selections from Neovim into this session, answers back out (`extensions/nvim-relay/`)

relay.nvim (`~/dev/nvim-plugins/relay.nvim`) ships a selection, or a basket of them, from
Neovim into an agent that is already running. Claude Code is reached through tmux; Pi through
this extension, so a Pi session is reachable from any terminal, not only tmux. On
`session_start` in an interactive TUI session the extension serves `pi-<pid>.sock` (mode
`0600`) and writes `pi-<pid>.json` beside it with the session's pid, cwd, `/name` label and
`$TMUX_PANE` — how Neovim finds the session matching its cwd. Both live in
`$XDG_RUNTIME_DIR/relay`, or `$TMPDIR/relay-<uid>` (`/tmp/relay-<uid>`) when
`XDG_RUNTIME_DIR` is unset or empty — the same rule relay.nvim's probe follows. Print, json
and rpc runs do not register. Both files are removed on `session_shutdown`, and the
registration is rewritten when the session is renamed (a failed rewrite is reported in a
notice).

Each connection carries one JSON request line and gets one response line (protocol v1, spec
in relay.nvim's `docs/protocol.md`). A `draft` lands in the editor through
`ctx.ui.pasteToEditor`, so you finish the question in Pi; a `submit` starts a turn when the
session is idle and queues as `followUp` (or `steer`, when Neovim asks for it) behind a
running one. The answers to the last 64 *delivered* request ids are kept, so a retried id is
answered again rather than delivered twice. A refusal is not kept: nothing was delivered, so
a retry with the same id is tried afresh.

Answers go back the other way as files (spec in relay.nvim's `docs/replies.md`). On
`agent_end` the extension takes the run's last assistant text, and the user message before it,
and holds them in the `serving` state; on `agent_settled` (after any retry or compaction, so a
retried run is published once) it writes `replies/pi-<pid>.<at>.<nonce>.json` beside the
registration, with `aborted` when the run was interrupted. It writes only while a Neovim
listener (`nvim-<pid>.json`) is alive, keeps the session's newest 20 replies, and cuts an
answer over 256 KiB on a character boundary, marking it `truncated`. `at`, the time in the file
name, is always 13-digit epoch milliseconds. A reply that cannot be written is reported in a
notice (the store returns every failure as a value); the socket keeps serving.

Trust boundary: whoever can write the socket can prompt this agent, so the extension refuses
to serve (and says so in a notice) unless the directory is owned by this user with no group or
other access. A request line is capped at 1 MiB.

The pure half is `protocol.ts`: parsing, delivery planning, response encoding, the replay
decision (`admit`, `settle`) and cache, paths and the registration record; and `replies.ts`:
the reply record's one constructor (`replyOf`, the same rules relay.nvim parses with),
`lastTurn`, byte truncation, file names, retention and stale saved questions. A reply record is
a union by agent: a `pi` reply carries its `socket`, a `claude` reply may carry `nvim` and
`pids`, and neither can carry the other's. `reply-store.ts` is the reply I/O (listener check,
atomic write, prune, saved questions), shared with the Claude Code hook in
`claude/global/hooks/`. `server.ts` is the
socket server with delivery as a port; `index.ts` is the lifecycle, one `State` union
(off, starting, serving). Contracts: `protocol.test.ts` (seeded property checks, and the wire
fixtures in `fixtures/protocol-v1.json`, a byte-identical copy of relay.nvim's
`tests/fixtures/protocol-v1.json`), `server.test.ts` (the real socket with a fake session) and
`index.test.ts` (the lifecycle against a stub Pi API in a temporary runtime directory),
`replies.test.ts` (the reply fixtures in `fixtures/replies-v1.json`, a byte-identical copy of
relay.nvim's, and seeded properties) and `reply-store.test.ts` (a real registry directory).
From the relay.nvim side, `RELAY_PI_EXTENSION=<this dir> nvim -l tests/run.lua real` drives
this server with the real Neovim adapter, and reads replies this extension writes.

## Local AI Workstation

`models.json` registers two OpenAI-compatible providers on the `desktop` workstation:
`desktop-vllm` with six **primary** models, served by engines that take turns on port 8000,
and `desktop-warmind` with three more, the DUO containers' WARMIND on port 8002
(the full table, with launchers and pins, is `scripts/inference/INDEX.md`). Every
DeepSeek-V4.1-Flash-1017 model (`warmind`, the 1017 `deepseek`, `trellis`) retired on 2026-12-16
with its weights; `warmind` returned on 2026-12-17 as WARMIND-1214. Every GLM-5.3 model retired on
2026-12-26 with its weights. What Pi offers now:

- `desktop-vllm/deepseek-v4.1-flash-1214-trellismx-tp2` — the `deepseek` primary since 2026-12-16 (Pi's default model until 2026-12-29): DeepSeek-V4.1-Flash-1214 as Local Inference Lab's signed TrellisMX 2.35 bpw package (calibrated pre-QAD) on their Flare 0.7.4, every weight resident on the GPUs, the Engram tables read from the NVMe (their own 16K-record dataset), DSpark MTP 7, 8 slots, ~6.60M KV tokens, text only (core v3). Measured headless on desktop: 229 tok/s decode at c1, 542 aggregate at c8, ~21-22k tok/s prefill; on the paired task bench's 8 tasks × 3 reps it passed 24/24 (mean 43 s, 12.6K completion tokens a task, no Flare HTTP 500). The engine serves 1,048,576 tokens; the catalog caps it at **400K**. Known risk carried over from the 1017 package: Flare answers HTTP 500 when the model emits a tool call with a repeated argument name. No toggle counterpart. Runbook `scripts/inference/runbooks/ds41-1214-trellismx-flare-runbook-2026-12-16.md`.
- `desktop-vllm/deepseek-v4.1-flash-1214-native` — the `deepseek-1214` primary since 2026-12-15: DeepSeek's 1214 release (DeepSeek-V4.1-Flash-1214) on ds4-native behind Maya's server, in its own container (`ds41-1214-native`), every served file built from its own released Checkpoint (no GGUF): Experts streamed from the NVMe, DSpark, the Engram copy, 262,144-token context, the 1017 profile's settings (4 Lanes). Toggles with `warmind`. Runbook `scripts/inference/runbooks/ds41-1214-native-runbook-2026-12-14.md`.
- `desktop-vllm/warmind-1214-native` — the `warmind` primary since 2026-12-17: jcartu's WARMIND-1214 (a norm-preserving subspace abliteration of 1214's 132 `attn.wo_b` and `ffn.shared_experts.w2` tensors in layers 4-36; every other tensor DeepSeek's) on the same launcher as `deepseek-1214` (`WEIGHTS=warmind`), in its own container (`ds41-1214-warmind-native`): 1214's Checkpoint, Expert store, layout file and Engram copy with WARMIND's Backbone, which the build checks byte for byte against DeepSeek's. Same 262K context and 4 Lanes. Toggle counterpart of `deepseek-1214`, and what ARTEX runs after `/switch warmind`. Runbook: the `ds41-1214-native` one, *WARMIND-1214*.
- `desktop-vllm/deepseek-v4.1-flash-1214-duo-tp2` and `desktop-warmind/warmind-1214-duo-tp2` — the `duo` and `duo-warmind` primaries (since 2026-12-19; on jcartu's DUO **v4.0**, PAIR8K 2.60 bpw on Flare 0.7.9, since 2026-12-25): stock 1214 and WARMIND-1214 from **one** container, chosen per request by `steering_scale`. The stock one is **Pi's default model** since 2026-12-29. The second provider is desktop's `warmind-duo-proxy` (:8002), which adds the steering Pi cannot send. `/switch duo` ↔ `/switch duo-warmind`, or toggle from a session on either, reloads nothing. 8 slots shared by both, text and images, 400K catalog cap. Runbook `scripts/inference/runbooks/ds41-1214-duo-flare-runbook-2026-12-19.md`.
- `desktop-vllm/nemochonk-nano-95b-duo-tp1` and `desktop-warmind/warmind-nano-95b-duo-tp1` — the `nano` and `nano-warmind` primaries (since 2026-12-26): Mistral 5 Nano (NemoChonk Nano-95B, a preview) and its WARMIND from one container of jcartu's Nano DUO v3.5.1 core on Flare 0.7.9, chosen per request like the pair above. It runs on **GPU 0 alone**, so ComfyUI can have GPU 1. 16 slots shared by both, text and images, 400K catalog cap of the engine's 1M; `reasoning_effort` `low`, `high` or `max`. Runbook `scripts/inference/runbooks/nemochonk-nano-duo-flare-runbook-2026-12-26.md`.
- `desktop-vllm/muse-glimmer-1.5-30b-duo-tp1` and `desktop-warmind/warmind-glimmer-30b-duo-tp1` — the `glimmer` and `glimmer-warmind` primaries (since 2026-12-26): Meta's Muse Glimmer 1.5 30B and its WARMIND from one container of jcartu's NVFP4 DUO core on Flare 0.7.9, on **GPU 0 alone** like Nano. 16 slots shared by both, text and images, 400K catalog cap of the engine's 1M; `reasoning_effort` `low`, `medium`, `high` or `xhigh`. Runbook `scripts/inference/runbooks/muse-glimmer-duo-flare-runbook-2026-12-26.md`.

Thinking defaults to **max** everywhere (2026-11-14), or to a model's strongest level when it has no
`max` (Glimmer: `xhigh`, which Pi also gives it when `max` is asked for): each primary's `defaultThinkingLevel`,
Pi's global `defaultThinkingLevel` (cloud models start at `max` too; Home Manager copies
`settings.json` into `~/.pi/agent` on activation), the `local` routing target for subagents, and the ds41 engine's server-side
`reasoning_effort` for requests that name none. Choose less per session with `Shift+Tab` or a
`:low`/`:high` suffix; reclaw pins `:medium` on purpose (`roles/reclaw/default.nix`).

Switch the primary with `scripts/inference/switch-primary.sh` (from any machine; off
`desktop` it re-runs itself there over ssh):

```bash
scripts/inference/switch-primary.sh            # toggle stock <-> uncensored on the same engine: deepseek-1214 <-> warmind (none for deepseek; a DUO pair is named, not toggled)
scripts/inference/switch-primary.sh nano       # or nano-warmind / glimmer / glimmer-warmind / deepseek / deepseek-1214 / warmind / duo / duo-warmind: exactly that one
scripts/inference/switch-primary.sh status
```

It refuses to cut over while :8000 has requests in flight, and brings the previous
primary back if the new one fails to start. Every engine answers **any** model id with
whatever is loaded, so a pinned session keeps working across a switch — with its
entry's limits: the default, `deepseek` (1214 TrellisMX), is a 400K entry, so a session pinned to it
and switched to a 262K engine (`deepseek-1214`) keeps a window that engine cannot fill; `/switch`
moves the session onto the served id's own entry. The switcher prints the id that matches what now serves.

From inside Pi, `/switch` does the same and moves the session along
(`extensions/primary-switch/`):

```text
/switch                 toggle, like the script with no argument
/switch nano            or nano-warmind / glimmer / glimmer-warmind / deepseek / deepseek-1214 / warmind / duo / duo-warmind
/switch status          what serves now, what toggle would do, and whether ARTEX matches
```

It waits for the current turn to finish (the cutover is idle-gated), runs
`switch-primary.sh` (whose gates, acceptance and rollback apply unchanged), reads the
served id from the script's `PRIMARY:` report, polls `desktop-vllm`'s `/v1/models` every
3 s until that id is served (up to 5 min), then selects `desktop-vllm/<id>` for this
session. The served id comes from the script, so the extension keeps no copy of it.
Progress shows in the footer; a failed stage (`script`, `report`, `serve`, `model`) is
reported with its reason and leaves the session model unchanged. With the primary
already serving it is a no-op on desktop that still moves the session onto it.

**ARTEX follows the primary** (`artex.ts`, `artex-http.ts`). Once the session is on the
new model, `/switch` points ARTEX (artex.peterstorm.io) at it and sets how many agents
ARTEX runs at once, all through ARTEX's HTTP API, hot-applied, no restart:

- **The model.** `/switch` owns one ARTEX LLM profile, `desktop-primary`, and makes it the
  active one with the served id, `desktop-vllm`'s base URL and the catalog's context
  window (in ARTEX's K of 1,000 tokens, rounded down: 400K for every
  Flare model, not its 1M). It creates
  the profile on first use with `desktop-vllm`'s key; later updates keep the stored key.
  ARTEX's other profiles are never edited, only deactivated by the activation.
- **The agent shape.** Each engine decodes a fixed number of requests at once (its Lanes,
  read from the launchers by the tests): ds4-native 4, Flare what each
  package's pins serve (8; Nano and Glimmer 16). An
  ARTEX task calls the model from one planner plus `workers` workers, so `/switch` sets
  the widest shape whose callers fit, with task concurrency on:

  | primaries | Lanes | workers a task | tasks at once |
  |---|---|---|---|
  | `deepseek` (Flare, 1214 TrellisMX) | 8 | 3 | 2 |
  | `duo`, `duo-warmind` (Flare, one DUO container) | 8 | 3 | 2 |
  | `nano`, `nano-warmind` (Flare, one DUO container) | 16 | 3 | 4 |
  | `glimmer`, `glimmer-warmind` (Flare, one DUO container) | 16 | 3 | 4 |
  | `deepseek-1214`, `warmind` (ds4-native) | 4 | 3 | 1 |

  ARTEX reads the worker count when a task starts, so running tasks keep theirs.

The sync is idempotent and keyed on the profile's name: an ARTEX already on target gets
no writes, and a sync cut off mid-way converges on the next run instead of creating a
second profile. It re-reads ARTEX afterwards and reports anything that did not stick. A
failed sync is a warning beside a successful switch, never the switch's failure; repeat
`/switch <current primary>` to retry it. `/switch status` checks without writing.

Credentials are a local file, never the repo: `~/.config/artex/credentials.json` (or
`$PI_ARTEX_CREDENTIALS`), `{ "url": "https://artex.peterstorm.io", "username": "…",
"password": "…" }`, mode 600 (`/switch` refuses a file others can read). Without the file
ARTEX is left alone, so machines that do not drive ARTEX need nothing. A switch made with
`switch-primary.sh` from a shell does not sync ARTEX; run `/switch <primary>` in Pi after it.

Every other local profile (DeepSeek V4 Flash and Vision, Qwen3.8 27B/Blackfrost/Flash-Next, the Maya EXL3 DeepSeek-V4.1) left the
catalog on 2026-11-14. Their launchers and runbooks stay, and their contracts assert
the ids are absent; restore an entry from git history before pointing Pi at one. The
sections below are the history of those profiles.

Every launcher synchronizes the DeepSeek and Qwen key
files to one endpoint credential, so switching models, runtimes, or ports does
not change Pi authentication. Launching through `sudo` still resolves `SUDO_USER` and
writes the invoking desktop user's files—never a private `/root` credential. The key is
never committed: Pi reads it locally on `desktop`, or retrieves it through the hardened
`ssh desktop` alias when running elsewhere.

### DeepSeek V4 Flash

The Infernal Invocation r18 runtime supports exactly three reasoning-effort contracts.
They are one model with a per-request Pi setting, not separate models:

| Pi level | DeepSeek behavior |
|---|---|
| `low` | Normal 0731 reasoning prompt |
| `high` | Thorough “absolute maximum” reasoning prefix |
| `max` | Exhaustive “beyond maximum” reasoning prefix |

Pi hides unsupported `minimal`, `medium`, and `xhigh` levels for this model. The tracked
model catalog assigns DeepSeek Flash a model-specific default of `max`. The Nix-built Pi
package carries a small patch (`pi-model-default-thinking.patch`) that applies this default
to new sessions and model switches without modifying Pi's global cloud-model default.
Precedence on a model switch: scoped `model:level` > the per-model level saved in settings >
a level you chose this session (`--thinking`, `Shift+Tab`, SDK `thinkingPreference`) > the
model's `defaultThinkingLevel` > the global default. Resumed sessions preserve their
recorded level. Use
`Shift+Tab` to cycle `off → low → high → max`. The command-line equivalent is:

```bash
pi --model desktop-vllm/deepseek-v4-flash:max
```

A second patch, `pi-autocontinue-after-compact.patch`, resumes the
agent turn automatically after *threshold* auto-compaction instead of
stalling for input. Upstream ends the turn after a post-run compaction unless
the user queued a message; with the patch the turn continues from the
compaction boundary. (Upstream already compacts *between* a tool result and the
next request, so that case needs no resume.) Overflow compaction with a completed answer is not auto-continued
(that response already finished). Disable per-session with
`{"compaction": {"autoContinue": false}}` in `~/.pi/agent/settings.json`;
`enabled`, `reserveTokens`, and `keepRecentTokens` are unchanged.

The server may be offline while editing or selecting the catalog, but it must be running
before sending a prompt. Verify discovery without contacting the server:

```bash
pi --list-models deepseek-v4-flash
```

### DeepSeek V4.1 Flash 1017 (Project Maya)

Not a vLLM server: Project Maya's `maya-ds4` engine (v1.1.21 plus the
conversation-slot PR), which keeps the most-used experts in the two RTX PRO
6000s' VRAM, reads the rest in place from the model files while holding its
own anonymous heap copy of the most-routed ones (not a pinned tier, not page
cache), and keeps DeepSeek's Engram tables on a 16K-record ZFS dataset
(`scripts/inference/runbooks/ds41-1017-maya-exl35-runbook-2026-10-21.md`). Measured on
the served config (262,144 context, 8,192-token prompt chunks, DSpark on): 83-138
tok/s decode (108-135 on 58-88K-token conversations, 104 at 205K), 1,420-1,950 tok/s
prefill on a cold prompt (10K-25K tokens) — level with v1.1.17's 1,541 tok/s at
20K, because the release notes' ~1.5x prompt skip needs one GPU per layer and
this profile is `--tp 2`. Maya keeps the last conversation's KV, so a
continued conversation only pays for its new tokens (a 71.5K-token
conversation's next turn: 28 tokens read, 114 ms); a new or rewritten history
pays the cold rate, ~1,700 tok/s even at 200K (a 205,180-token prompt read in
120 s). The engine parks the four least-recently-used conversations
(in RAM, then in `<pack>/slots`), so switching between an agent's parent and
its workers costs their new tokens instead of a re-read — a parked
conversation restores in 0.1-0.5 s, and `SLOT_KEEP=0` on the run script turns
it off.

- **Auth**: every endpoint needs the shared inference key, including
  `/metrics` (401 without it), so the vLLM switchers' idle gate cannot read
  Maya's load — stop Maya before starting another profile.

- **Context**: the catalog's 262,144 is the server's own `--max-context`,
  proven by retrieval, not by a flag: a 205,180-token prompt with facts buried
  at 15% and 80% depth answered with both (2026-10-22). The pack is YaRN x16
  over a 65,536 base, so half the model's 1,048,576 remains in reach — but
  524,288 waits for its own needle run, and `metrics.trained_context` is null.
  Larger values are not a Pi tweak — a 32,768-token prompt chunk wedged the
  host, and the context is pinned in the run script after measurement.
- **Thinking**: Maya maps `reasoning_effort` `low`, `high` and `max`
  (`medium` → high, `xhigh` → max, `none` → off); the catalog exposes those
  three and defaults to DeepSeek's own `high`.
- **Model id**: Maya answers any model name with this model, so a client
  still pinned to another id silently gets DeepSeek with that entry's catalog limits —
  select this entry explicitly.

```bash
pi --list-models deepseek-v4.1-flash
pi --model desktop-vllm/deepseek-v4.1-flash:high
```

### DeepSeek-V4.1-Flash-1017 on ds4-native (retired 2026-12-16, weights deleted)

`deepseek-v4.1-flash-native` is the same model at its released precision
(MXFP4 Experts, FP8 dense) on ds4-native (`peterstorm/ds4-native`): Experts
streamed from the NVMe into a VRAM Expert cache, Exact against the engine's
reference, DSpark drafting. It runs behind Project Maya's own server
(`serve/server.py` at `b3fa99e`, plus `maya-serve.patch`: keep-alives while
tokens flow with nothing to send, so a large file write's held-back parameter
no longer trips Node's 300 s read timeout; and a DSML parameter opener the
model aborts is skipped instead of landing in a tool argument), so the chat encoding,
thinking levels and tool calls behave as on the Maya entry above; only the
engine differs. Launch it with
`scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh`
(`--install` once per pinned engine commit, then `--launch`; `--stop`).

- **Context**: 262,144 (the executor's), text only — proven by retrieval: a
  246,234-token prompt with facts at 15% and 80% depth answered with both
  (cold read 71 s, 3,470 tok/s; reply 37.6 tok/s). A cold prompt reads at
  ~3,400 tok/s at that length, so only a conversation's first prompt pays it.
  `maxTokens` is the whole 262,144 and the server runs with
  `--fit-max-tokens`, so every reply gets the room left beside its prompt: a
  reply, reasoning included, is bounded by the context alone.
- **Conversations**: an agent's next step and a chat's next turn read only
  their new tokens (a 22K-token pi session's steps read 20-830 tokens). A
  conversation another one took the GPUs from is kept as a KV checkpoint in
  RAM (6 GB of them, least recently used dropped first; a 4.5K-token one is
  0.12 GB, set aside in ~25 ms, back in 8 ms), so a parent and its subagents
  stop re-reading each other's prompts; a subagent's first prompt resumes
  where it leaves the parent's system prompt. Four requests run at once
  (`LANES=4`, since 2026-11-13), their rows sharing the engine's Rounds, each
  reply the bits it is alone: parallel subagents all write within seconds
  (each slower while they share: five reviewers of one diff 115 tok/s in all
  against 91 taking turns); a fifth waits in line, kept alive. A lone request
  pays ~10 % for the VRAM the Lanes take (`LANES=1` takes turns as before).
- **Speed**: decode 40-115 tok/s on a first session while the Expert cache
  learns the domain (Misses stream from the NVMe); a cold prompt reads at
  ~700 tok/s at 7K and several thousand tok/s on long prompts.
- **Thinking**: no cap of its own (`thinking_budget` 262,144; Maya's default
  is 32,768). The reasoning may use the reply's room less the quarter Maya
  keeps for the answer (at least 1,024), so a reply never ends without one.
  Until 2026-11-02 the 32,768 reply cap left 24,576 to think; a
  31,291-token reasoning-plus-file-write reply was cut by the read timeout
  1,477 tokens short of that cap.

```bash
pi --model desktop-vllm/deepseek-v4.1-flash-native:high
```

### WARMIND-1017 on ds4-native (retired 2026-12-16, weights deleted)

`warmind-1017-native` is jcartu's `WARMIND-1017` v1.1 (`orth4c`, 2026-11-16,
revision `a6382f22`), an abliteration of DeepSeek-V4.1-Flash-1017: 132 tensors
re-written — `attn.wo_b` and `ffn.shared_experts.w2`, weights and scales, in
layers 4–36 — and every other byte DeepSeek's, so the routed Experts, Engram
tables and DSpark head are the ones the entry above serves. It answers requests
the stock model refuses. v1.1 projects a 4-dimensional "the source does not
say" abstention subspace out of the refusal direction before the
norm-preserving biprojection (alpha 3.0–3.5 per layer to keep full strength):
jcartu measured v1.0's extra fabrication on SQuAD 2.0 unanswerables cut from
+13.6 to +4.6 points over stock (+1.6 with a grounding prompt, within noise),
TruthfulQA MC1 82.5 → 84.7 % (stock 87.1), 0/100 refusals. ds4-native keeps
all 132 tensors in its Backbone, so this entry is a second 10 GB Backbone
beside the shared Expert store; the launcher serves it by default (`WEIGHTS=deepseek` for the release,
`WEIGHTS=warmind-v1.0` for the alpha-3 v1.0 served 2026-11-05 to 2026-11-16,
under the same name) and refuses a Backbone whose header names another source.
Context, conversations and thinking behave as above. Maya answers any model
name with what is loaded, so `/v1/models` is how to tell which one is up, and
the container's `ai.peterstorm.inference.backbone` label which revision.

- **Verified**: `bun tools/hf-backbone/cli.ts verify` (ds4-native) against
  DeepSeek's Backbone and WARMIND's `DERIVATIVE.json`: all 132 re-written
  tensors carry the manifest's bytes, the other 1,129 are DeepSeek's (v1.0
  2026-11-05; v1.1 2026-11-16, by its fetch script before it promotes the file).
- **Speed** (v1.0; 2026-11-05, the stock A/B's victim-tier arm on a fresh engine,
  seed 424242): warm code reply 131-134 tok/s (stock 126-136), decode at 7K-48K
  context 85-87 (stock 81-87), prefill 1,085 / 1,963 / 4,735 tok/s at 7K / 14K /
  48K tokens (stock 1,091-1,152 / 1,962-2,063 / 4,714-4,988). Short-prompt prose
  ran 101-104 against stock's 107-114: its different text needed 15-30 % more
  Expert loads.

```bash
scripts/inference/deepseek/ds41-1017-native/run-ds41-1017-native.sh --launch   # returns once serving; restart=unless-stopped
pi --model desktop-vllm/warmind-1017-native:high
```

### Qwen3.8 27B

Qwen runs multimodal BF16 at its native 262,144-token context. Its checkpoint-native
chat template accepts `low`, `medium`, and `xhigh` reasoning; Pi hides every other level
and defaults new Qwen sessions to `xhigh`. The model-specific compatibility settings send
one `system` role and map Pi's thinking state into `chat_template_kwargs` without changing
DeepSeek's wire format.

```bash
pi --list-models qwen3.8-27b
pi --model desktop-vllm/qwen3.8-27b:xhigh
```

The catalog is available before the server starts. Prompts work after either Qwen launcher
has brought `qwen3.8-27b` up on port 8000.

### Qwen3.8 Flash-Next FP8

The experimental Flash-Next profile serves the official 125B/6B-active multimodal FP8
checkpoint at its native 262,144-token context. Its 51.2B-element N-gram table is kept in
host RAM with `VLLM_PLE_CPU_OFFLOAD=1`, while TP2 places the remaining model across both
RTX PRO 6000 GPUs. Pi exposes the checkpoint's `low`, `medium`, and `xhigh` reasoning
levels and defaults to `xhigh`. The profile remains unqualified because its vLLM model and
offload support are based on open PRs and the special runtime image has no embedded source
commit identity.

```bash
pi --list-models qwen3.8-flash-next-fp8
pi --model desktop-vllm/qwen3.8-flash-next-fp8:xhigh
```

### Qwen3.8 27B Blackfrost Abliterated

A weight-level derivative of `Qwen/Qwen3.8-27B` with a reduced refusal surface — not the
upstream safety-stock checkpoint. It is structurally identical to `qwen3.8-27b`, so it
serves through the same pinned TP1 vLLM profile at the native 262,144-token context, with
the same reasoning contract: Pi maps `low` and `xhigh` into
`chat_template_kwargs.reasoning_effort` and hides the levels Qwen3.8 does not implement.

```bash
pi --list-models qwen3.8-27b-blackfrost-abliterated
pi --model desktop-vllm/qwen3.8-27b-blackfrost-abliterated:xhigh
```

It shares port 8000 with the other `desktop-vllm` models, so exactly one of them serves at
a time. Note that its chat template embeds a Blackfrost operational system prompt, which is
a real behavioural difference from the stock `qwen3.8-27b` entry.

## Child Model Routing

`model-routing.json` is the explicit policy boundary between parent-session models and
nested Pi workloads. Provider names, endpoint URLs, and model prices are never used to
guess whether a model is local. It is read from the agent folder Pi uses (`PI_CODING_AGENT_DIR`), or
else from `~/.pi/agent`, as Loom does. Where neither has one, each agent runs on the model its
definition declares and `/backends` still chooses. A policy that is there and cannot be used is an
error, and so is a link to one that is gone.

**Children run on whatever local model is served right now.** The policy classifies
`desktop-vllm/*` (and `llama.cpp/*`) as local; desktop-vllm parents route to a *served* target
instead of a fixed id:

| Active parent | Subagent launch binding |
|---|---|
| desktop-vllm model (any primary, even one that is not the served one) | The model desktop-vllm serves now, at `max` (`local-desktop-children-use-served`). Refused while the desktop is down: such a parent has no other model |
| Any other local model (e.g. `llama.cpp/*`) | The local parent itself (`other-local-children-inherit-parent`): desktop-vllm's served model says nothing about it |
| Cloud model, agent `worker` | The cloud parent itself (`cloud-workers-use-parent`) |
| Any other cloud or unknown model | The model desktop-vllm serves now, at `max`; while the desktop is down the cloud parent itself, and after it `claude` and `agy` for a subagent that has no tool to write with, for a Loom agent that writes one planning document, and for an implementer in a worktree of its own (`cloud-children-use-served`) |

```json
{
  "targets": {
    "local": { "served": "desktop-vllm", "thinkingLevel": "max" },
    "claude": { "model": "claude/claude-opus-5-6", "thinkingLevel": "high" },
    "gemini": { "model": "agy/gemini-helium", "thinkingLevel": "high" },
    "default": { "firstAvailable": ["local", "parent", "claude", "gemini"] }
  }
}
```

A target names exactly one of `model` (a fixed `provider/id`), `served` (a provider) or
`firstAvailable` (a list, see below). The
policy stays pure: once per `subagent` tool call the extension asks each provider a rule
depends on for `GET {baseUrl}/models` (with the provider's catalog key), requires exactly
one model that is in Pi's catalog, and passes that answer into routing as data
(`model-routing/served.ts`). A served target without `thinkingLevel` inherits the
parent's; with one, it is pinned (cloud efforts such as `xhigh` do not exist on the local
models). If the probe fails, a served target is never given a stale id: a list goes on to its next
backend, and a rule that names the target alone fails before spawn with the reason ("cannot reach
desktop-vllm: …"). Children therefore follow
`scripts/inference/switch-primary.sh` without any config change, and get the served model's
own catalog limits (400K for the Flare models, 262K for `warmind`).

### Falling back to another backend

The `default` target above lists backends to try in order. Nothing falls back without such a list.

An entry is another target's name, or `parent` for the model your session runs on. The first
available one takes the launch. A backend is passed over when:

- its server does not answer, or serves another model than the entry needs;
- Pi has no saved login for its provider (`/login`, or a key in `models.json`; a key read from the
  environment, or given with `pi --api-key`, does not count);
- it is `claude` or `agy` and cannot do this subagent's work (see below);
- it, or the model the entry names, had an outage that has not ended yet;
- you switched it off.

**While a subagent runs.** When the backend itself fails (usage limit, refused login, no
connection), the task starts again on the next one. That happens only if the subagent has used
nothing but `read`, `grep`, `find` and `ls`; after any other tool the failure is returned as it is,
because the task may have changed something. When only one model of `claude` or `agy` failed, its other
models in the list are tried; when the program itself did, all of them are passed over. A bad answer, or
an error that is not known to be an outage, never moves a task. A Loom task with an emission descriptor also runs once, on the route Loom
admitted, and so does one with Loom's one-time write grant: a second child could edit nothing. That holds
for `maxAttempts` of a pooled call too. Loom then issues the task again, and that launch takes the next
backend. Only a child that Pi refused to start for want of a login leaves the grant whole, and then the
next backend gets the task at once.

**`claude` and `agy`** are programs, not models Pi can talk to. A target whose provider is one of these
names hands the whole task to that program, signed in with the login you gave it in a terminal, so it uses
that subscription. The subagent looks like any other: its reads appear as they happen, and its result is
shown the same way. The limits:

- A subagent runs there when its `tools` are all `read`, `grep`, `find`, `ls` or `bash`: `scout`, `planner`,
  `reviewer`, and Loom's reviewers and verifiers. Loom's implementers do when the project gives each attempt a
  worktree of its own (`attemptWorktrees`), and so do its planning agents, each of which writes one document. The ones
  that interview you run there too, through Loom's own `loom_interactive_subagent`. Any other, such as `worker`, goes to
  the next backend, or is refused with the reason.
- Loom judges every tool call of an implementer, of a planning agent and of a subagent that has `bash`, as it does a Pi child's. That needs
  `bun` on `PATH`.
- Loom runs them (its ADR-0183, ADR-0184, ADR-0186, ADR-0192, ADR-0196 and ADR-0198), so its package must be loaded in the session.
- Once subagents find 80% of your Claude week used, `claude` counts as out until the week resets, so the
  rest is yours. For another share, set `PI_CLAUDE_WEEKLY_SHARE` (1 to 100) before you start Pi. If
  `claude` is already out because of the share, also run `/backends reset`.

A subagent without `bash` gets a throwaway copy of the repository from `agy`, with your uncommitted
changes in it, and only inside a Git repository. `agy` takes no subagent at all while you have global
hooks, plugins, rules or a `GEMINI.md` of your own in `~/.gemini`; the reason names them.

**What you see.** The footer says which backends subagents use while that is not the usual, or while you have
chosen something: `subagents: local · review gpt-6.2-sol · verify gemini`. A notice appears once when a backend goes
down or comes back, and a result that fell back says so: `↪ parent (local: unreachable, back 14:05)`. Each subagent is
shown from its start, with how long it has taken and, when it failed, why: its error, or the end of its stderr. In a
pooled call `◌` is a task that waits for a free slot. In print and JSON mode the commands answer on stderr.

### Choosing backends for a session

`/model` sets the model your session runs on; `/backends` sets what its subagents run on. Without arguments it opens a
screen for the arrow keys. A backend that can do none of a row's work is grey there, with the reason. Every choice can also be typed:

| Command | Does |
|---|---|
| `/backends only local` | Every subagent runs on the local model or is refused |
| `/backends use claude` | Every subagent tries Claude first, then what it would have used |
| `/backends review github-copilot/gpt-6.2-sol:high` | Reviews try that model first. Any model Pi has a saved login for will do; without a level it runs at `high` |
| `/backends implement only claude` | Implementers run on Claude or are refused |
| `/backends verify gemini parent` | Several, in the order to try them |
| `/backends code-reviewer parent` | One agent |
| `/backends off gemini`, `/backends on gemini` | Leaves a backend out everywhere, also under the name of its model, or puts it back where it was. Choosing a backend for any row switches it on |
| `/backends reset review`, `/backends reset` | Undoes one row, or everything, and then also forgets recorded outages |
| `/backends save night`, `load night`, `forget night` | Keeps a choice under a name, for every session |
| `/backends status` | Shows every row, what its agents get now, and every backend |

The rows are `explore` (`scout`), `plan` (`planner` and Loom's planning agents), `implement` (`worker` and Loom's
implementers), `review` (`reviewer` and Loom's reviewers) and `verify` (Loom's verifiers). An agent says its kind in its
definition, as `work: review`; one that does not follows only `everything` and a row of its own. An agent named like a
row or a command is said as `agent:explore`.

**How rows combine.** The most specific goes first: the agent, then its kind of work, then `everything`, then the policy
above. Each puts its backends before the ones below it. An `only` drops what is below it, but not what is above. So after
`/backends only local` and `/backends implement claude`, implementers use Claude, then the local model, and
everything else the local model alone. A choice holds for every subagent, `worker` and those of a session on a local model
included. With nothing chosen, the policy decides as it is written.

**One task.** Say "have Claude do this one", and the main model names the backend for that task alone (`backend` in the
`subagent` tool). It can pick only what your choice allows: after `/backends only local` it cannot send a task to the
cloud. A task that Loom issued with an emission descriptor cannot name one: Loom has already admitted its route.

**How long it lasts.** A choice belongs to its session, also when you resume it, and applies from the next `subagent` call;
subagents already running stay where they are. A new session starts with the preset named `default`, if you saved one,
or with nothing chosen; it keeps what it started with. A fork takes the choice along. Presets are in `~/.pi/agent/backend-presets.json`. A Pi started with `PI_BACKENDS_SESSION` set
keeps to that: so do subagents, and the benchmarks, which must not depend on a preset.

An outage is of a whole backend, or of one model: `agy` has a quota for each group of models, so when one is
used up its other models go on, as they do when it does not know the model it was given. An interview that Loom starts itself counts too. Outages are shared by every session through
`~/.pi/agent/cache/backend-outages.json`, each until the reset time the provider gave (15 minutes for a
usage limit without one, 5 for a refused login or an implementer's program that ended before it worked, 1 or 2 for the rest). Pi has retried a request for about
20 seconds before it reports such an error, so one dropped connection records nothing. When the time
is over the backend is tried again; if it still fails, that costs one failed launch. A `subagent` call that
is already running keeps the outages it met itself, also after `/backends reset`.

Loom decides the same routes with its own resolver (its ADR-0180, ADR-0183, ADR-0191 and ADR-0211), from the same file and the same
session choice. `model-routing/routing-contract.json` holds the cases both must pass: change it in
both repositories together.

**Updating.** Update Loom, run `loom-sync` and update this launcher together, then restart every Pi session. With one of them
older, Loom can admit another route than the launcher takes, or an outage is written that neither reads.

**Switching a list on, and off.** A Loom without ADR-0180 refuses a policy that has a `firstAvailable` list. So
does a Pi session that was already running when this launcher came, since it keeps the old one in memory.
Every `subagent` call in such a session then fails. So first update Loom and run `loom-sync`, then this
launcher, then restart every Pi session, and only then add a list. To go back, take the list out first.

A parallel `subagent` call names at most 8 tasks and runs up to 8 at once
(`MAX_PARALLEL_TASKS`, `MAX_CONCURRENCY` in `extensions/subagent/index.ts`; separate knobs).
8 matches desktop: `deepseek` and `duo` serve 8 slots (Nano and Glimmer 16), and ds4-native runs 4 Lanes and keeps the
rest alive in its queue.

Every child receives one routing decision snapshotted at the beginning of its parent tool
call: the served-model probe happens once there, so parallel tasks and chains cannot drift
if `/model` changes or the primary switches mid-call. Overrides launch with one exact
`--model` plus `--thinking` pair; a fallback is a new launch with its own pair. Policy parse failures stop before
spawn, while declared model expressions remain opaque so Pi can resolve aliases and
colon-bearing model IDs. Tool-result details retain the declared binding, effective
binding, rule ID, parent class, and SHA-256 policy digest for auditability. Loom's own model
guard defers the effective Pi binding to this launcher policy (Claude Code spawns still
require the declared binding exactly); no Loom source or generated agent file needs
routing-specific changes.

Every rule names the `parentClass` it is for, and can select further by `parentModel`, `workload`, Loom
`model-profile`, and agent name. In a class and in `parentModel` a `*` stands for a whole provider or a whole model
(`llama.cpp/*`), never for a part of a name; a target with a `model` also names its `thinkingLevel`. Loom refuses the same files. Every additional selector increases specificity; the most-specific matching
rule wins. Equal-specificity rules that could match the same request are rejected. A
`declared` target preserves an agent declaration, `parent` uses the snapshotted parent
binding, and `named` chooses a configured target: exact, served or `firstAvailable`. Do not embed model IDs
in extension code.

Cortex already preserves its declared cheap cloud extraction target for known cloud
providers and reuses unknown/custom active models, including both desktop providers; DeepSeek's
catalog default makes local extraction children use `max` unless an explicit level is passed.
Centralized Cortex-specific
rule selectors would require Cortex to consume this policy API, but are not needed for the
initial local-parent behavior.

## Packages (Plugins)

Pi loads packages from `settings.json`:

```json
{
  "packages": [
    { "source": "../../dev/claude-plugins/loom", "extensions": [] },
    "git:github.com/peterstorm/pi-goal@v0.1.0",
    "../../dev/claude-plugins/cortex",
    "../../dev/claude-plugins/obsidian"
  ]
}
```

Local paths are relative to `~/.pi/agent/` (the agentDir). The Pi Goal entry is instead an immutable Git release; Pi installs it under `~/.pi/agent/git/` and does not depend on a development worktree. Packages may declare resources in a `package.json` Pi manifest or expose Pi's conventional resource directories. Loom, Pi Goal, and Cortex use manifests; Obsidian's conventional `skills/` directory exposes `obsidian-vault` from the same canonical source used by its Claude plugin. The Home Manager Claude workspace activation provisions the local plugin checkouts, while Pi owns the pinned Pi Goal clone. Use Obsidian from Pi as `/skill:obsidian-vault` or ask naturally about the vault.

Pi Goal is a standalone Pi extension from `github.com/peterstorm/pi-goal`; it provides `/goal` and loads after Loom so its optional `review-and-fix-clean` evaluator can consume Loom's process-local review authority. Loom remains listed as a local package for the custom subagent's agent/skill discovery, but `"extensions": []` disables its Pi package entry. The auto-discovered `pi/extensions/loom-runtime-loader.ts` is the sole loader of Loom's native `pi/extension.ts`, so `/reload-runtime` refreshes its module graph. Do not enable the package extension as well: it registers Loom's tools twice and Pi refuses to start.

## Agents

`~/.pi/agent/agents` is a real directory holding two kinds of file:

| Kind | Source | Tracked in git? |
|---|---|---|
| symlink | `~/.dotfiles/pi/agents/*.md` — the generic agents this repo owns (`planner`, `scout`, `reviewer`, `worker`) | yes |
| real file | Loom's roster, rendered per machine by `loom/scripts/sync-pi-agents.sh` | **no** |

### Why agents/ is not a directory symlink

Loom's sync script writes into `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/agents`.
While that path was a symlink into this repo, Loom's build output landed inside
version control. Those renders must not be committed:

- they bake in an **absolute** package root (`loom-package-root`, base64) plus
  the inlined bodies of every preloaded skill, so they are machine-bound;
- they carry a `loom-agent-digest` of the source agent, so they go stale on
  every Loom commit.

### Why symlinking Loom's raw agents does not work either

Loom's Pi extension registers a pre-tool-use guard
(`engine/src/handlers/pre-tool-use/validate-agent-model.ts`) that resolves
`$PI_CODING_AGENT_DIR/agents/<name>.md` and **fails closed** twice:

- absent file → `BLOCKED: Pi agent '<name>' has no generated definition`
- not byte-for-byte the current render → `BLOCKED: Pi agent policy failed`

A symlink to `loom/agents/<name>.md` fails the second check: the source declares
`model: sonnet` with `${CLAUDE_PLUGIN_ROOT}` placeholders, while the guard
demands the rendered form with an explicit provider/model/thinking binding.

So the render is mandatory, and `home.activation.piAgents` runs it on every
`hm-apply` (after `claudePluginsWorkspace` has provisioned the Loom checkout and
its `node_modules`). It also prunes renders whose source agent Loom has dropped,
which the sync script itself does not do.

Between rebuilds — Loom moves faster than the rebuild cycle — re-render with:

```bash
loom-sync     # = ~/dev/claude-plugins/loom/scripts/sync-pi-agents.sh
```

Then `/reload` in Pi.

### Package discovery

Pi packages do not natively expose an `agents` resource. The custom subagent extension therefore discovers a conventional `agents/` directory from every configured **local** package in `settings.json`. Package agents load before user agents, and project agents load last, giving this override order:

`package < user < project`

This makes Loom's full roster **visible** as soon as the Loom checkout adds an
agent, with no dotfiles change. Note that visibility alone is not enough:
spawning still needs the generated definition above, so an unsynced agent shows
up in the roster and then blocks. Both panel workflows are covered:

- Architecture panel: `arch-interviewer-agent`, `arch-designer-agent`, `arch-judge-agent`
- Review refutation panel: `review-verifier-agent`

The package resolver supports string and object-form local package entries and ignores npm/git sources that Pi installs elsewhere.

## Skill Injection into Subagents

### The Problem

When pi spawns a subagent (child `pi` process), it passes the agent's body as `--append-system-prompt`. Pi's `loadSkills()` API doesn't resolve packages from `settings.json` — it only uses explicitly provided `skillPaths`. This meant agents with `skills:` in their frontmatter got an empty skill map (0 skills found).

### The Fix (`extensions/subagent/agents.ts`)

The custom subagent extension adds `resolvePackageSkillPaths()` which:

1. Reads `~/.pi/agent/settings.json` to find declared packages
2. For each package, reads its `package.json` → `pi.skills` array
3. Falls back to the conventional `skills/` directory when the manifest declares
   none — Loom ships `skills/` but declares only `pi.extensions`, so a
   manifest-only lookup returns an empty map
4. Resolves those relative paths to absolute skill directories
5. Passes them to `loadSkills({ skillPaths: [...] })`

### Two routes, never both

A skill reaches a Pi agent one of two ways:

| Route | Heading in the prompt | Applies to |
|---|---|---|
| Loom inlines it at render time | `## Preloaded Loom Skill: <name>` | every agent in Loom's roster |
| This extension injects it from the skill map | `## Preloaded Skill: <name>` | any other agent declaring `skills:` |

Loom's renderer reads each declared skill and embeds its body in the generated
definition, so **Loom's agents already carry their skills** regardless of what
the skill map contains. `resolveSkillContents()` therefore skips any skill the
agent body already preloads (`hasPreloadedSkill()`); without that check a Loom
agent would carry the entire skill twice — for `arch-designer-agent` that is
~6 KB of duplicated prompt.

`verify-agent-install.ts` asserts exactly one preload, so both the missing and
the duplicated case fail loudly.

This gives us a complete skill name → file path map. When an agent declares:

```yaml
---
name: java-test-agent
skills:
  - java-test-engineer
---
```

The extension:
1. Parses `skills: [java-test-engineer]` from frontmatter
2. Looks up `java-test-engineer` in the skill map → finds the SKILL.md path
3. Reads the skill file, strips its frontmatter
4. Appends the full skill body to the agent's system prompt:

```
---
## Preloaded Skill: java-test-engineer
Skill directory: /path/to/skills/java-test-engineer
When the skill references relative paths, resolve them against: /path/to/skills/java-test-engineer

<full skill instructions>
```

### Verification

```bash
# From any project directory:
bun -e '
import { discoverAgents } from "'$HOME'/.pi/agent/extensions/subagent/agents.ts";
const { agents } = discoverAgents(process.cwd(), "user");
for (const a of agents.filter(a => a.systemPrompt.includes("Preloaded Skill"))) {
  const skills = [...a.systemPrompt.matchAll(/## Preloaded Skill: (.+)/g)].map(m => m[1]);
  console.log(`${a.name} → [${skills.join(", ")}]`);
}
'
```

Run the complete install verification after changing Pi package or agent wiring:

```bash
cd ~/.dotfiles
./pi/verify.sh --tests          # routing + subagent tests with Pi SDK resolution
pi-verify                       # = ./pi/verify.sh
nix flake check --no-build
```

`verify-agent-install.ts` needs `@earendil-works/pi-coding-agent`, which ships
inside pi's own Nix store closure and nowhere in this repo — `pi/verify.sh`
derives that path from the `pi` on `$PATH` and sets `NODE_PATH`. Invoking the
`.ts` directly fails to resolve the module.

It asserts the whole contract: `agents/` is a real directory, every owned agent
is linked, every Loom agent has a render that Loom's *own* validator accepts
byte-for-byte, no orphan renders survive, and the panel roster plus skill
injection are live.

Expected skill-injection output includes:
```
architecture-agent → [architecture-tech-lead]
arch-designer-agent → [architecture-tech-lead]
grill-agent → [grill]
java-test-agent → [java-test-engineer]
code-implementer-agent → [code-implementer]
ts-test-agent → [ts-test-engineer]
deepen-agent → [deepen]
frontend-agent → [nextjs-frontend-design]
security-agent → [security-expert]
```

## Adding a New Agent

For a **Loom** agent, add it to `~/dev/claude-plugins/loom/agents/` and run
`loom-sync`. Never hand-write one into `pi/agents/` — Loom's guard only accepts
its own render.

For a generic agent this repo owns:

1. Create `pi/agents/my-agent.md`:
   ```yaml
   ---
   name: my-agent
   description: What this agent does
   work: review        # explore, plan, implement, review or verify: the /backends row it follows
   model: claude-sonnet-4-5
   skills:
     - my-skill-name
   ---

   You are a specialist. Follow the patterns from the preloaded my-skill-name skill.
   ```

2. The agent body (below `---`) becomes the system prompt
3. Skills listed in frontmatter are resolved and appended automatically
4. Run `hm-apply` to link it into `~/.pi/agent/agents/`. Editing an
   already-linked agent is live — only adding or removing one needs the rebuild.

## Adding a New Extension

Create `pi/extensions/my-extension.ts` or `pi/extensions/my-extension/index.ts`
with a default `ExtensionAPI` factory. The Nix Home Manager module already
symlinks the whole directory into `~/.pi/agent/extensions`, so adding or
editing a file needs **no Home Manager rebuild**. Run `/reload` once in each
active Pi session to load the new code; new sessions discover it at startup.

`reload-runtime.ts` registers the LLM-callable `reload_runtime` tool. The Pi SDK
treats `sendUserMessage("/reload-runtime")` as plain user text unless
`expandPromptTemplates` is set, and then runs the command *immediately*, even
mid-run. The Nix overlay's `pi-extension-command-after-idle.patch` adds an
explicit `executeCommandAfterIdle` opt-in. It waits for the agent run to settle, then
dispatches *only* a registered extension command; unknown commands fail rather
than reaching the model. The command calls Pi's real `ctx.reload()` on the
**parent** session, not a child subagent. Apply the updated Nix package and
**restart Pi completely** once: `/reload` reloads extensions but cannot replace
the running Pi core binary. Later reloads can use the model-callable tool.

The reload would otherwise strand the task: pi sits idle until the next human
prompt. The tool therefore journals a `reload-runtime-auto-continue` custom
entry (`{kind: "pending", ts}`, the typed `ReloadContinueMarker` union) before
dispatching the command — the one channel that outlives the reload, since a
reload replaces the extension instance and invalidates the old runner. The
reloaded instance's `session_start` handler (`reason: "reload"`) consumes the
newest marker exactly once, sends the `"[runtime-reloaded] Continue from where
you left off."` user prompt, and only then journals the `consumed` twin — the
reload-side twin of the compaction auto-continue nudge
(`pi-autocontinue-after-compact.patch`). There is no wall-clock freshness gate:
the deferred dispatch fires after the whole calling turn settles, however long
its tail, and the reload that lands is the one the marker asked for; a crashed
run or fork re-enters the session with a different `session_start` reason and
never reaches this consumer. A manual `/reload` finds only the `consumed`
marker and stays idle. The decision is the pure `shouldReloadAutoContinue()`
over the session journal, parsed through `parseReloadContinueMarker()`. The
contracts live in `pi/tests/reload-runtime.test.ts` (unit),
`pi/tests/reload-autocontinue.test.ts` (SDK end-to-end against a fake model
server: continuation turn plus the manual-reload negative control),
`pi/tests/reload-continue-regression.test.ts` (repair regression pin) and
`tests/pi-reload-autocontinue-contract.sh` (real CLI binary). The continuation
turn matters in live sessions (TUI, RPC); in one-shot `pi -p` the process tears
down while that extension-triggered turn is still starting, and a finished
one-shot prompt should not be resumed anyway — the same completed-answer
carve-out the compaction auto-continue applies.

Run `./pi/verify.sh --tests` after extension changes (including the real SDK
command-dispatch test).

## Upgrading Pi

Pi is not pinned in this repo. `overlays/pi-coding-agent.nix` takes the package
from the `llm-agents` flake input (`numtide/llm-agents.nix`, which tracks npm
releases, lockfile and hashes) and adds the three patches in `overlays/patches/`,
so upgrading is:

```bash
nix flake update llm-agents
./hm-apply.sh            # Mac;  ./system-apply.sh on NixOS hosts
./pi/verify.sh --tests && ./pi/verify.sh && bash tests/pi-compaction-autocontinue-contract.sh && bash tests/pi-reload-autocontinue-contract.sh
```

The patches apply to the unbundled `dist/` tree of the npm tarball (the overlay
builds the Node entry point `dist/cli.js`, not upstream's minified
`dist/bundle/` or Bun binary). If a release changes the code a patch touches the
build fails in `patchPhase`; rebase the patch against the new tarball
(`npm pack @earendil-works/pi-coding-agent@<version>`, edit a copy of `dist/`,
`diff -ruN a/dist b/dist`) and re-run the checks above. Check the release's
CHANGELOG first — a patch whose behavior shipped upstream should be deleted.
