{ config, pkgs, lib, util, ... }:

let
  # Skill directories owned by this dotfiles repo, exposed to agy chats via RECLAW_AGY_SKILLS.
  # Verified by NixOS assertions below so renaming or deleting one fails evaluation instead of
  # silently dropping skills at runtime.
  dotfilesSkillDirs = [
    "claude/project/meta/skills"
    "claude/global/skills"
    "pi/skills/impeccable"
  ];

  # How many login sessions there were when the bot stopped, for telling a crash from a logout. A failed query is not zero sessions.
  stopAudit = pkgs.writeShellScript "reclaw-stop-audit" ''
    PATH=${lib.makeBinPath [ pkgs.coreutils pkgs.gnugrep pkgs.systemd ]}
    dir=/home/peterstorm/.local/share/reclaw
    mkdir -p "$dir"
    if list=$(loginctl list-sessions --no-legend 2>/dev/null); then sessions=$(printf '%s' "$list" | grep -c .); else sessions=unknown; fi
    echo "[$(date -Iseconds)] stopped: result=$SERVICE_RESULT exit=$EXIT_CODE/$EXIT_STATUS sessions=$sessions" >> "$dir/stop-audit.log"
  '';
in
(util.sops.mkSecretsAndTemplatesConfig
  # 1. Secrets — decrypted to /run/secrets/
  [
    (util.sops.hostSecret "reclaw-telegram-token" "reclaw.yaml" "telegram_token" { owner = "peterstorm"; group = "users"; })
    # ARTEX admin credential for the artex-task-watcher scheduled skill (API login only).
    (util.sops.hostSecret "reclaw-artex-admin-password" "reclaw.yaml" "artex_admin_password" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-gemini-api-key" "reclaw.yaml" "gemini_api_key" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-google-email" "reclaw.yaml" "google_email" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-google-password" "reclaw.yaml" "google_password" { owner = "peterstorm"; group = "users"; })
    # OAuth client for /mail (read-only Gmail; reclaw docs/adr/0018)
    (util.sops.hostSecret "reclaw-gmail-client-id" "reclaw.yaml" "gmail_client_id" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-gmail-client-secret" "reclaw.yaml" "gmail_client_secret" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-garmin-email" "reclaw.yaml" "garmin_email" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-garmin-password" "reclaw.yaml" "garmin_password" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-prej-api-key" "reclaw.yaml" "prej_api_key" { owner = "peterstorm"; group = "users"; })
    (util.sops.hostSecret "reclaw-shelfatlas-api-key" "reclaw.yaml" "shelfatlas_api_key" { owner = "peterstorm"; group = "users"; })
    # Apify API token for the ig-ingest skill (scripts/ig-ingest.ts → apify/instagram-scraper).
    (util.sops.hostSecret "reclaw-apify-token" "reclaw.yaml" "apify_token" { owner = "peterstorm"; group = "users"; })
  ]

  # 2. Templates — systemd env file (no 'export' prefix)
  [
    {
      name = "reclaw-env";
      content = ''
        TELEGRAM_TOKEN=${config.sops.placeholder."reclaw-telegram-token"}
        GEMINI_API_KEY=${config.sops.placeholder."reclaw-gemini-api-key"}
        GOOGLE_EMAIL=${config.sops.placeholder."reclaw-google-email"}
        GOOGLE_PASSWORD=${config.sops.placeholder."reclaw-google-password"}
        GMAIL_CLIENT_ID=${config.sops.placeholder."reclaw-gmail-client-id"}
        GMAIL_CLIENT_SECRET=${config.sops.placeholder."reclaw-gmail-client-secret"}
        GARMIN_EMAIL=${config.sops.placeholder."reclaw-garmin-email"}
        GARMIN_PASSWORD=${config.sops.placeholder."reclaw-garmin-password"}
        PREJ_API_KEY=${config.sops.placeholder."reclaw-prej-api-key"}
        SHELFATLAS_API_KEY=${config.sops.placeholder."reclaw-shelfatlas-api-key"}
        APIFY_TOKEN=${config.sops.placeholder."reclaw-apify-token"}
        FUGUE_TOKEN=${config.sops.placeholder."fugue-team-token"}
      '';
      owner = "peterstorm";
      group = "users";
    }
  ]

  # 3. NixOS configuration
  {
    # nix-ld: run unpatched, dynamically-linked ELF binaries on NixOS.
    # Reclaw is a bun/JS project; several npm devDependencies ship prebuilt
    # generic-linux binaries (e.g. @biomejs/cli-linux-x64/biome, esbuild) that
    # NixOS can't exec out of the box — `bun run lint` (biome 1.9.4) otherwise
    # dies with "Could not start dynamically linked executable". Enabling nix-ld
    # provides the stub loader + a base library set so the pinned npm binary
    # runs as-is, with zero version drift from package.json / biome.json.
    programs.nix-ld.enable = true;
    programs.nix-ld.libraries = with pkgs; [
      stdenv.cc.cc.lib  # libstdc++ / libgcc_s — Rust & native node addons
      zlib
      openssl
    ];

    # Skills that read the open web run in a sandbox (reclaw docs/adr/0017):
    # bwrap builds it and socat links its loopback port to reclaw's egress
    # proxy. Both must be on the service PATH below; without them every
    # `web-reader` skill fails rather than run unsandboxed.
    environment.systemPackages = with pkgs; [ bubblewrap socat ];

    # Redis instance for reclaw on port 6381. Dedicated port, not 6380: fugue's
    # hand-rolled dev redis convention (redis-server --daemonize yes, started to
    # dodge the busy 6379) grabbed 6380 on 2026-09-15 and reclaw — whose redis
    # runs unauthenticated — was shut down with it and crash-looped for 4h on
    # NOAUTH. Production gets a port no dev workflow contests.
    #
    # Redis >= 8.10.1 writes RDB format 15 into Reclaw's multipart AOF; older
    # releases (nixpkgs once regressed to 8.8.1) cannot read it and leave the
    # durable BullMQ state offline. Upgrades are safe, downgrades are not.
    assertions = [
      {
        assertion = lib.versionAtLeast config.services.redis.package.version "8.10.1";
        message = "reclaw: services.redis.package is ${config.services.redis.package.version}; need >= 8.10.1 to read Reclaw's RDB format 15 AOF.";
      }
    ] ++ map (rel: {
      assertion = builtins.pathExists (../.. + "/${rel}");
      message = "reclaw: RECLAW_AGY_SKILLS path ${rel} does not exist in this dotfiles checkout.";
    }) dotfilesSkillDirs;
    services.redis.servers.reclaw = {
      enable = true;
      port = 6381;
      settings = {
        appendonly = "yes";
        appendfsync = "everysec";
      };
    };

    # Linger so user services run without active login
    users.users.peterstorm.linger = true;

    # Headless box: a short power-key press must not take the whole homelab
    # down (2026-09-18 hard reset). Graceful reboots happen via ssh/systemctl.
    services.logind.settings.Login = {
      HandlePowerKey = "ignore";
    };

    # Agents slice — parent of every agent run's transient scope
    # (reclaw-agent-<uuid>.scope, created by reclaw's runner via systemd-run;
    # see reclaw docs/adr/0013-agent-run-containment.md). 2026-11-17: a
    # `vitest run | grep -m3` orphaned ~12 fork workers (5.3G) inside
    # reclaw.service's own cgroup; its MemoryHigh throttled the bot's event loop
    # for an hour and Telegram + BullMQ stalled. Agent workloads now live here,
    # away from the bot:
    #   - hard MemoryMax and NO MemoryHigh: past the ceiling the kernel OOM-kills
    #     the biggest process (the test runner), it does not throttle the slice
    #     into an hour-long stall;
    #   - MemorySwapMax caps how much of the overflow swap may absorb before
    #     that OOM kill (6.5G of swap is what stretched the stall).
    # Shared by all concurrent runs (chat + scheduled skills).
    systemd.user.slices.reclaw-agents = {
      description = "Reclaw agent runs";
      sliceConfig = {
        MemoryMax = "8G";
        MemorySwapMax = "1G";
      };
    };

    # Reclaw user service — restartable without sudo/polkit
    systemd.user.services.reclaw = {
      description = "Reclaw Telegram AI Agent";
      after = [ "network.target" ];
      wantedBy = [ "default.target" ];
      # A user unit is there for every user, and a second bot would take the first one's messages.
      unitConfig.ConditionUser = "peterstorm";

      # Stop the crash-loop after 5 restarts within 5 minutes — without
      # these, an unhandled rejection at boot would loop forever every 10s.
      # These belong on the [Unit] section, not [Service].
      startLimitBurst = 5;
      startLimitIntervalSec = 300;

      serviceConfig = {
        Type = "simple";
        # Cap the bot's own cgroup. Agent runs and everything they spawn live
        # in reclaw-agents.slice (above), so this now holds the bot, cortex
        # extraction and small helpers (~0.2-0.4G anon). Limits kept from when
        # agent sessions shared this cgroup (13.2G cache-heavy peak 2026-09-18).
        MemoryHigh = "4G";
        MemoryMax = "6G";
        WorkingDirectory = "/home/peterstorm/dev/claude-plugins/reclaw";
        EnvironmentFile = config.sops.templates."reclaw-env".path;
        ExecStart = "${pkgs.bun}/bin/bun run src/main.ts";
        ExecStopPost = stopAudit;
        Restart = "on-failure";
        RestartSec = "10s";
      };

      environment = {
        HOME = "/home/peterstorm";
        # wrappers BEFORE current-system/sw: NixOS ships the raw (non-setuid)
        # sudo binary in systemPackages (sudo.nix:319), so with the previous
        # ordering `sudo` resolved to the store copy and failed with
        # "must be owned by uid 0 and have the setuid bit set" in reclaw-hosted
        # sessions. The setuid wrapper only lives in /run/wrappers/bin.
        PATH = lib.mkForce "/home/peterstorm/.nix-profile/bin:/nix/profile/bin:/home/peterstorm/.local/state/nix/profile/bin:/etc/profiles/per-user/peterstorm/bin:/nix/var/nix/profiles/default/bin:/run/wrappers/bin:/run/current-system/sw/bin";
        REDIS_HOST = "127.0.0.1";
        REDIS_PORT = "6381";
        WORKSPACE_PATH = "/home/peterstorm/dev/claude-plugins/reclaw/workspace";
        SKILLS_DIR = "/home/peterstorm/dev/claude-plugins/reclaw/workspace/skills";
        PERSONALITY_PATH = "/home/peterstorm/dev/claude-plugins/reclaw/workspace/personality.md";
        # agy is the primary (since 2026-12-31), with its own login in a file (reclaw ADR 0028); its model is RECLAW_AGY_MODEL.
        # Claude serves what agy cannot, with its own OAuth login in ~/.claude, not a sops key. Its model is
        # RECLAW_CLAUDE_MODEL below. A chat keeps the backend it started or fell back on until /new (reclaw ADR 0015), so
        # a change here reaches new chats and the scheduled skills. The RECLAW_PI_* pins are the defaults for every bare
        # `pi` target: skills that declare `backend: pi` and the bare pi entry of a skill's `fallback:` or
        # RECLAW_CHAT_FALLBACK. A fallback target pinned as `pi:<provider>/<model>[:thinking]` overrides both for that
        # target.
        AGENT_BACKEND = "agy";
        # An id from `agy models`; it includes the effort. Unset means agy's own default.
        RECLAW_AGY_MODEL = "gemini-4-neon-high";
        # agy-backend.ts sets inheritCustomizations: false, so without this list agy chats
        # discover no installed skills. Colon-separated absolute paths. `workstation-power` is
        # intentionally omitted: every subcommand connects to 192.168.0.58/80 and reads
        # ~/.config/sops or SSH keys, which agy's chat sandbox blocks.
        RECLAW_AGY_SKILLS = lib.concatStringsSep ":" (
          [ "/home/peterstorm/dev/claude-plugins/obsidian/skills/obsidian-vault" ]
          ++ map (rel: "/home/peterstorm/.dotfiles/${rel}") dotfilesSkillDirs
        );
        # 2026-11-28: chat falls back to Claude when the pi provider cannot
        # serve (unreachable, rate limited, quota, auth — the same trigger set
        # as a skill's `fallback:`), like the scheduled skills already do. The
        # desktop (192.168.0.80:8000) dropped off the LAN 2026-11-26 19:30 and
        # chat failed every turn for two days while skills answered on Claude.
        # 2026-12-22: an ordered list (reclaw ADR 0016), so it holds whichever
        # backend is primary. A single "claude" could never run while
        # AGENT_BACKEND was claude. Sonnet first: when only the primary model is
        # refused, the conversation keeps its context. A Claude usage limit or
        # outage skips to pi, and that turn moves the conversation until /new.
        # 2027-01-01: Claude Sonnet → pi Copilot Sonnet 5.5 → pi local desktop
        # DeepSeek. Copilot's catalog lists Sonnet 5.6, but this account's
        # availableModelIds exposes only 5.5 (and 5), so 5.5 is the newest usable.
        # A Copilot quota is provider-scoped and skips only the Copilot target;
        # the local desktop-vllm target is last.
        # Needs reclaw PR #72 (merged 2027-01-01, commit 834e7bf9): older reclaw
        # rejects a model on a pi fallback target at startup. Keep the reclaw
        # checkout on main at or after that merge before applying this role.
        RECLAW_CHAT_FALLBACK = "claude:sonnet,pi:github-copilot/claude-sonnet-5.5:medium,pi:desktop-vllm/deepseek-v4.1-flash-1214-duo-tp2:max";
        # Model of every Claude run that pins none (chat, skills, research), so
        # the interactive /model default no longer decides it. An alias or a
        # hyphenated id: reclaw refuses to start on a dotted one.
        RECLAW_CLAUDE_MODEL = "opus";
        # Each agent run gets its own transient scope in reclaw-agents.slice
        # (defined above). A timed-out run is torn down as a whole cgroup, which
        # also reaches setsid/nohup descendants that a PID signal never could.
        # BindsTo: restarting the bot ends in-flight runs (no headless agent
        # writing a session the next turn resumes). RuntimeMaxSec bounds
        # background work a finished turn left running (4h).
        RECLAW_AGENT_CONTAINMENT = "systemd-scope";
        RECLAW_AGENT_SLICE = "reclaw-agents.slice";
        RECLAW_AGENT_BINDS_TO = "reclaw.service";
        RECLAW_AGENT_RUNTIME_MAX_SEC = "14400";
        # Test-runner worker caps, passed through to agent sessions. Vitest
        # otherwise forks nproc-1 = 15 workers at ~400M each.
        VITEST_MAX_FORKS = "4";
        VITEST_MAX_THREADS = "4";
        # Too many unsolicited "it waits for your answer" messages from agents
        # in tmux. /tmux and replies still work; the background poll sends nothing.
        RECLAW_TMUX_NOTICES = "off";
        # Pin pi's provider/model explicitly. Without these, pi falls back to
        # ~/.pi/agent/settings.json, whose default can drift silently (interactive
        # sessions share it) — the pin makes the inference target load-bearing
        # instead of incidental.
        # 2026-12-03: github-copilot / claude-sonnet-5.5, per user request: the
        # desktop provider (desktop-vllm, 192.168.0.80:8000) was unreachable and
        # chat had been answering from the Claude fallback.
        # pi authenticates with its own OAuth login (~/.pi/agent/auth.json), not
        # sops keys. Not self-hosted: Copilot quota and rate limits are the new
        # failure mode, and both count as "cannot serve" — chat falls back to
        # Claude (RECLAW_CHAT_FALLBACK), skills to their `fallback:`. The
        # earlier pins (desktop-vllm with GLM, DeepSeek or WARMIND; github-copilot
        # with claude-sonnet-5.5 or claude-opus-5.5) are in
        # `git log -p -- roles/reclaw/default.nix`.
        RECLAW_PI_PROVIDER = "github-copilot";
        # The :medium suffix is load-bearing. Without one pi takes
        # defaultThinkingLevel from ~/.pi/agent/settings.json, which interactive
        # sessions share: it went max on 2026-11-03 20:02 UTC and every scheduled
        # run inherited it (5-30x slower, per-skill timeouts tripped).
        # Vision-capable, so Telegram photo attachments work again (the local
        # DeepSeek/WARMIND pins were text-only). Scheduled skills share this pin:
        # RECLAW_PI_SCHEDULED_MODEL is unset on purpose, and its previous value
        # named a desktop model that does not exist on this provider.
        RECLAW_PI_MODEL = "claude-sonnet-5.5:medium";
        AUTHORIZED_USER_IDS = "5061662914";
        # Reviews of the Fugue host in roles/fugue are shown in the chat (reclaw docs/adr/0027). The port and the token
        # are that role's, so this role does not evaluate without it.
        FUGUE_URL = "http://127.0.0.1:${config.systemd.user.services.fugue.environment.PORT}";
        OBSIDIAN_VAULT_PATH = "/home/peterstorm/dev/notes/remotevault";
        TZ = "Europe/Copenhagen";
        # Location for skills that fetch weather/sun (open-meteo, etc).
        # Defaults match Copenhagen — change here when travelling long-term.
        LATITUDE = "55.665";
        LONGITUDE = "12.57";
        TZ_NAME = "Europe/Copenhagen";
        LOCATION_NAME = "Copenhagen";
        PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
        # Native Node addons loaded via dlopen (sharp/onnxruntime via Cortex local embeddings)
        # do not consult NIX_LD_LIBRARY_PATH; they need LD_LIBRARY_PATH present at process start.
        LD_LIBRARY_PATH = "/run/current-system/sw/share/nix-ld/lib";
      };
    };
  }
) { inherit config lib; }
