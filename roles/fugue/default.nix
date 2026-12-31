# A Fugue host for my own DAGs, and the merge desk that starts runs on it (github.com/peterstorm/home-dags). Reviews
# are shown by reclaw (roles/reclaw: FUGUE_URL, FUGUE_TOKEN). Both services run from a checkout of that repository, as
# reclaw does; the README there says how to update them and what to do when the Redis below is lost. When one of them stops
# working the chat only stays quiet: reclaw's homelab-watchdog skill looks at both every day.
#
# The command `merge-desk` is for the sessions that make pull requests; .claude/rules/merge-desk.md tells them when to use it.
{ config, lib, pkgs, util, ... }:

let
  checkout = "/home/peterstorm/dev/agentic/home-dags";
  port = 3700; # home-dags' README names it too
  redisPort = 6382;
  rules = "%h/.dotfiles/.claude/rules/merge-desk.md";
  owned = { owner = "peterstorm"; group = "users"; };

  # `gh auth token` instead of a copy of the token in sops: it follows the login. The user is named, because the
  # active account can be the company's.
  exportGitHubToken = "GITHUB_TOKEN=$(gh auth token --hostname github.com --user peterstorm); export GITHUB_TOKEN";
  withGitHub = name: command: pkgs.writeShellApplication {
    inherit name;
    runtimeInputs = [ pkgs.gh pkgs.bun pkgs.git ];
    text = ''
      ${exportGitHubToken}
      exec ${command}
    '';
  };
  # An older Fugue ignores BIND_ADDRESS and listens on every interface, and the checkout decides which one is installed.
  firstWithBindAddress = "0.28.0";
  onlyWithBindAddress = pkgs.writeShellApplication {
    name = "fugue-has-bind-address";
    runtimeInputs = [ pkgs.jq pkgs.coreutils ];
    text = ''
      installed=$(jq -er .version node_modules/@fuguejs/host/package.json)
      if ! printf '%s\n' ${firstWithBindAddress} "$installed" | sort -V -C; then
        echo "Fugue $installed would listen on every interface: install ${firstWithBindAddress} or newer" >&2
        exit 1
      fi
    '';
  };
  host = withGitHub "fugue-host" "bun node_modules/@fuguejs/host/src/main.ts";
  desk = withGitHub "merge-desk-round" "bun scripts/merge-desk.ts";
  fugueUrl = "http://127.0.0.1:${toString port}";
  # For the sessions that make pull requests. It runs in the checkout, not in the session's directory: Bun would load that
  # directory's .env and bunfig.toml into a process that holds the tokens. Only `wait` talks to Fugue, so nothing else gets
  # that token. Whatever fails out here ends with 2, "it cannot be told": 1 would mean that the pull request is not merged.
  command = pkgs.writeShellApplication {
    name = "merge-desk";
    runtimeInputs = [ pkgs.bun pkgs.coreutils pkgs.gh pkgs.git pkgs.systemd ];
    text = ''
      trap 'exit 2' ERR
      if [ "''${1:-}" = wait ]; then
        FUGUE_TOKEN=$(cat ${config.sops.secrets."fugue-team-token".path})
        export FUGUE_TOKEN
      fi
      ${exportGitHubToken}
      export FUGUE_URL=${fugueUrl} MERGE_DESK_FROM="$PWD"
      cd ${checkout}
      exec bun scripts/hand-over.ts "$@"
    '';
  };
in
(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.hostSecret "fugue-admin-token" "fugue.yaml" "admin_token" owned)
    (util.sops.hostSecret "fugue-token-store-keys" "fugue.yaml" "token_store_keys" owned)
    (util.sops.hostSecret "fugue-team-token" "fugue.yaml" "team_token" owned)
  ]
  [
    ({ config }: {
      name = "fugue-env";
      content = ''
        ADMIN_TOKEN=${config.sops.placeholder."fugue-admin-token"}
        FUGUE_TOKEN_STORE_KEYS=${config.sops.placeholder."fugue-token-store-keys"}
      '';
    } // owned)
    ({ config }: {
      name = "merge-desk-env";
      content = "FUGUE_TOKEN=${config.sops.placeholder."fugue-team-token"}\n";
    } // owned)
  ]
  {
    # Its own instance, not reclaw's: Fugue keeps waiting runs and the team token's digest here, so nothing may be
    # evicted, and a full one must not take reclaw's queues with it.
    services.redis.servers.fugue = {
      enable = true;
      port = redisPort;
      settings = {
        appendonly = "yes";
        appendfsync = "everysec";
        maxmemory = "256mb";
        maxmemory-policy = "noeviction";
      };
    };

    # Both services and the timer run without a login. A user unit is there for every user, so each names the one it is for.
    users.users.peterstorm.linger = true;

    environment.systemPackages = [ command ];
    # Claude Code gets the rule through ~/.claude/rules, a link to this repository's .claude/rules that is made by hand, not
    # here. The link below is what pi reads in every session. `L` leaves a file alone that is there already: the rule then has
    # to be added to it. The file ends with a rule for every session, on how to stop when it needs me: keep that one when the
    # merge desk goes. Do not link ~/.gemini/GEMINI.md here: Loom (ADR-0183) refuses `agy` as a subagent backend whenever a
    # global ~/.gemini/GEMINI.md exists.
    systemd.user.tmpfiles.users.peterstorm.rules = [
      "L %h/.pi/agent/AGENTS.md - - - - ${rules}"
    ];

    # Clean up the old ~/.gemini/GEMINI.md symlink on hosts that previously activated it, without touching any
    # hand-authored file or unrelated symlink.
    system.activationScripts.removeFugueGeminiMd.text = ''
      link="/home/peterstorm/.gemini/GEMINI.md"
      if [ -L "$link" ] && [ "$(${pkgs.coreutils}/bin/readlink "$link")" = "/home/peterstorm/.dotfiles/.claude/rules/merge-desk.md" ]; then
        ${pkgs.coreutils}/bin/rm "$link"
      fi
    '';

    systemd.user.services.fugue = {
      description = "Fugue host for my own DAGs";
      after = [ "network.target" ];
      wantedBy = [ "default.target" ];
      unitConfig.ConditionUser = "peterstorm";
      startLimitBurst = 5;
      startLimitIntervalSec = 300;
      environment = {
        PORT = toString port;
        # Without it Fugue listens on every interface, and Cilium needs this machine's firewall off.
        BIND_ADDRESS = "127.0.0.1";
        REDIS_URL = "redis://127.0.0.1:${toString redisPort}";
        DAGS_LOCAL_PATH = checkout;
        DAGS_REPO_URL = "https://github.com/peterstorm/home-dags"; # required, and unused with a local path
        HITL_REVIEWS_VIA_API = "true";
        # The host wants a model provider although no DAG here calls one. This is not a key.
        LLM_PROVIDER = "anthropic";
        ANTHROPIC_API_KEY = "no-dag-here-calls-a-model";
        TZ = "Europe/Copenhagen";
      };
      serviceConfig = {
        WorkingDirectory = checkout;
        EnvironmentFile = config.sops.templates."fugue-env".path;
        ExecStartPre = "${onlyWithBindAddress}/bin/fugue-has-bind-address";
        ExecStart = "${host}/bin/fugue-host";
        # Measured with 50 runs: 140 MB.
        MemoryMax = "512M";
        Restart = "on-failure";
        RestartSec = "10s";
      };
    };

    systemd.user.services.merge-desk = {
      description = "Asks about pull requests that wait for a merge";
      after = [ "fugue.service" ];
      unitConfig.ConditionUser = "peterstorm";
      environment.FUGUE_URL = fugueUrl;
      serviceConfig = {
        Type = "oneshot";
        WorkingDirectory = checkout;
        EnvironmentFile = config.sops.templates."merge-desk-env".path;
        ExecStart = "${desk}/bin/merge-desk-round";
        StateDirectory = "merge-desk";
        MemoryMax = "512M";
        TimeoutStartSec = "4min";
      };
    };
    systemd.user.timers.merge-desk = {
      wantedBy = [ "timers.target" ];
      unitConfig.ConditionUser = "peterstorm";
      timerConfig = {
        OnStartupSec = "2min";
        OnUnitInactiveSec = "5min";
      };
    };
  }
) { inherit config lib; }
