{pkgs, config, lib, util, inputs, ...}:

let
  # LAN hosts reachable over ssh through the Access-gated tunnel, one Access
  # token each (terraform local.ssh_hosts; ingress in argocd-homelab/cloudflared/
  # config.yaml). This one list drives the sops secrets, the env templates, the
  # proxy's host table and the ssh blocks below, so a host cannot be half-added.
  sshHosts = [ "desktop" "homelab" ];
in
(util.sops.mkSecretsAndTemplatesConfig
  # Define secrets
  ([
    (util.sops.userSecret "oc-dev-server" "openshift.yaml" "dev_server")
    (util.sops.userSecret "oc-stage-server" "openshift.yaml" "stage_server")
    (util.sops.userSecret "oc-prod-server" "openshift.yaml" "prod_server")
    (util.sops.userSecret "flexii-db-password" "db_secrets.yaml" "flexii_database_password")
    (util.sops.userSecret "oister-db-password" "db_secrets.yaml" "oister_database_password")
    (util.sops.userSecret "dk-secondbrands-fugue-prod-db-password" "db_secrets.yaml" "dk_secondbrands_fugue_prod_database_password")
    (util.sops.userSecret "keycloak-client-secret" "keycloak.yaml" "keycloak_client_secret")
    (util.sops.userSecret "azure-client-secret" "keycloak.yaml" "azure_client_secret")
    (util.sops.userSecret "keycloak-admin-password-onr" "keycloak.yaml" "keycloak_admin_password_onr")
    (util.sops.userSecret "keycloak-admin-password-opr" "keycloak.yaml" "keycloak_admin_password_opr")
    (util.sops.userSecret "cf-access-vllm-id" "cloudflare-access.yaml" "vllm_client_id")
    (util.sops.userSecret "cf-access-vllm-secret" "cloudflare-access.yaml" "vllm_client_secret")
    # Kept separate from the long-lived Cloudflare service-token file so an
    # inference-only rotation can be shipped through dotfiles and applied atomically.
    (util.sops.userSecret "vllm-api-key" "inference-api.yaml" "vllm_api_key")
    # alert-bridge's dedicated Uptrends API account, the source of truth for the
    # OpenShift SealedSecret (kube_apps_openshift alert-bridge/prod).
    (util.sops.userSecret "uptrends-api-username" "uptrends.yaml" "api_username")
    (util.sops.userSecret "uptrends-api-password" "uptrends.yaml" "api_password")
    (util.sops.userSecret "jira-pat" "jira.yaml" "pat")
    # Atlassian Cloud API token, for reading Jira Cloud issues. Separate from
    # jira-pat: Cloud authenticates email:token with Basic auth at the site URL.
    (util.sops.userSecret "jira-cloud-site" "jira-cloud.yaml" "site")
    (util.sops.userSecret "jira-cloud-email" "jira-cloud.yaml" "email")
    (util.sops.userSecret "jira-cloud-api-token" "jira-cloud.yaml" "api_token")
    # Portainer access token for the Flexii Rator Portainer (portainer.ipr.flexii.dk),
    # for reading containers, env and logs. Portainer takes it as X-API-Key.
    (util.sops.userSecret "portainer-url" "portainer.yaml" "url")
    (util.sops.userSecret "portainer-api-token" "portainer.yaml" "api_token")
    # Azure AI Foundry test project (Hi3G-Infra-Tools / rg-infra-tools-ai): the
    # `fugue` Application Insights resource that Foundry's Tracing tab reads,
    # and the OpenAI-Infra-PH model endpoint and key, for running fugue against
    # Foundry locally.
    (util.sops.userSecret "azure-foundry-appinsights-connection-string" "azure-foundry.yaml" "appinsights_connection_string")
    (util.sops.userSecret "azure-foundry-openai-endpoint" "azure-foundry.yaml" "openai_endpoint")
    (util.sops.userSecret "azure-foundry-openai-api-key" "azure-foundry.yaml" "openai_api_key")
    # Classic PAT of peterstorm-oi-flex with ONLY the read:packages scope (GitHub
    # Packages' Maven registry takes no fine-grained tokens). It can download
    # oister-flexii packages and nothing else: git and gh keep using the gh
    # keychain token, and publishing happens in CI with CI's own token.
    (util.sops.userSecret "maven-github-packages-token" "maven.yaml" "github_packages_token")
  ]
  # Every ssh host has its own Access token (terraform local.ssh_hosts): a leaked
  # or rotated vLLM token, or another host's, must not open a path to this sshd.
  ++ lib.concatMap (host: [
    (util.sops.userSecret "cf-access-ssh-${host}-id" "cloudflare-access.yaml" "ssh_${host}_client_id")
    (util.sops.userSecret "cf-access-ssh-${host}-secret" "cloudflare-access.yaml" "ssh_${host}_client_secret")
  ]) sshHosts)
  
  # Define templates
  ([
    (util.sops.envTemplate "openshift-env" {
      OC_DEV_SERVER = "oc-dev-server";
      OC_STAGE_SERVER = "oc-stage-server";
      OC_PROD_SERVER = "oc-prod-server";
    })
    (util.sops.envTemplate "db-env" {
      FLEXII_DATABASE_PASSWORD = "flexii-db-password";
      OISTER_DATABASE_PASSWORD = "oister-db-password";
      DK_SECONDBRANDS_FUGUE_PROD_DATABASE_PASSWORD = "dk-secondbrands-fugue-prod-db-password";
      KEYCLOAK_CLIENT_SECRET = "keycloak-client-secret";
      AZURE_CLIENT_SECRET = "azure-client-secret";
      KEYCLOAK_ADMIN_PASSWORD_ONR = "keycloak-admin-password-onr";
      KEYCLOAK_ADMIN_PASSWORD_OPR = "keycloak-admin-password-opr";
    })
    # Loaded per command: `with-secrets uptrends -- <cmd>`.
    (util.sops.envTemplate "uptrends-env" {
      UPTRENDS_API_USERNAME = "uptrends-api-username";
      UPTRENDS_API_PASSWORD = "uptrends-api-password";
    })
    # Loaded per command: `with-secrets jira -- <cmd>`. Pass it as a header
    # (Authorization: Bearer $JIRA_PAT), never in a URL.
    (util.sops.envTemplate "jira-env" {
      JIRA_PAT = "jira-pat";
    })
    # Loaded per command: `with-secrets jira-cloud -- <cmd>`. Hand the token to
    # curl on stdin (`-K -`), never in argv or a URL.
    (util.sops.envTemplate "jira-cloud-env" {
      JIRA_CLOUD_SITE = "jira-cloud-site";
      JIRA_CLOUD_EMAIL = "jira-cloud-email";
      JIRA_CLOUD_API_TOKEN = "jira-cloud-api-token";
    })
    # Loaded per command: `with-secrets portainer -- <cmd>`. Hand the token to
    # curl on stdin (`-K -`, as `header = "X-API-Key: ..."`), never in argv or a URL.
    (util.sops.envTemplate "portainer-env" {
      PORTAINER_URL = "portainer-url";
      PORTAINER_API_TOKEN = "portainer-api-token";
    })
    (util.sops.envTemplate "cf-access-env" {
      CF_ACCESS_CLIENT_ID = "cf-access-vllm-id";
      CF_ACCESS_CLIENT_SECRET = "cf-access-vllm-secret";
    })
    # Loaded per command: `with-secrets azure-foundry -- <cmd>`. Names match
    # what fugue reads (LLM_PROVIDER=azure, Foundry trace backend); the
    # deployment is the cheap model on OpenAI-Infra-PH, not a secret.
    (util.sops.configTemplate "azure-foundry-env" ''
      export APPLICATIONINSIGHTS_CONNECTION_STRING='${config.sops.placeholder."azure-foundry-appinsights-connection-string"}'
      export AZURE_OPENAI_ENDPOINT='${config.sops.placeholder."azure-foundry-openai-endpoint"}'
      export AZURE_OPENAI_API_KEY='${config.sops.placeholder."azure-foundry-openai-api-key"}'
      export AZURE_OPENAI_DEPLOYMENT='gpt-4o-mini'
      export AZURE_OPENAI_MODEL='gpt-4o-mini'
    '')
    # OpenAI-compatible client env, loaded per command: with `vllm-forward`
    # running, `with-secrets vllm -- <client>` needs no further flags.
    (util.sops.configTemplate "vllm-env" ''
      export OPENAI_API_KEY='${config.sops.placeholder."vllm-api-key"}'
      export OPENAI_BASE_URL='http://localhost:8000/v1'
    '')
    # Maven user settings, linked to ~/.m2/settings.xml below. Server id "github"
    # matches every project's <repository><id>github</id>, so plain mvn, ./mvnw,
    # IDEs and Loom checks resolve oister-flexii packages with no env vars.
    (util.sops.configTemplate "maven-settings" ''
      <settings xmlns="http://maven.apache.org/SETTINGS/1.0.0"
                xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                xsi:schemaLocation="http://maven.apache.org/SETTINGS/1.0.0 https://maven.apache.org/xsd/settings-1.0.0.xsd">
        <servers>
          <server>
            <id>github</id>
            <username>peterstorm-oi-flex</username>
            <password>${config.sops.placeholder."maven-github-packages-token"}</password>
          </server>
        </servers>
      </settings>
    '')
  ]
  ++ map (host: util.sops.envTemplate "cf-access-ssh-${host}-env" {
    CF_ACCESS_SSH_CLIENT_ID = "cf-access-ssh-${host}-id";
    CF_ACCESS_SSH_CLIENT_SECRET = "cf-access-ssh-${host}-secret";
  }) sshHosts)
  
  # Configuration
  (let
    # Secret sets loadable on demand: `with-secrets <set>... -- <cmd>`. One
    # source of truth for the names, the usage text and the template paths.
    # None of these is sourced into an interactive shell: an exported secret is
    # inherited by every process the shell starts, coding agents included, which
    # is what agent-config worms (e.g. AI-Hulud, Dec 2026) harvest.
    secretSets = {
      db = "db-env";
      vllm = "vllm-env";
      uptrends = "uptrends-env";
      jira = "jira-env";
      jira-cloud = "jira-cloud-env";
      portainer = "portainer-env";
      azure-foundry = "azure-foundry-env";
    };
    secretSetNames = lib.concatStringsSep ", " (lib.attrNames secretSets);

    # e.g. `with-secrets db -- mvn spring-boot:run`; contract and refusals in
    # lib/with-secrets.nix, exercised by tests/with-secrets.nix.
    withSecrets = import ../../../../lib/with-secrets.nix { inherit pkgs lib; }
      (lib.mapAttrs (_: template: config.sops.templates.${template}.path) secretSets);

    # ssh ProxyCommand for the hosts behind the Access-gated tunnel:
    # `cf-access-ssh-proxy <host>` speaks ssh over stdin/stdout through
    # `cloudflared access ssh`, with that host's own token. The token comes from
    # sops and reaches cloudflared via TUNNEL_SERVICE_TOKEN_* so it never sits in
    # argv — ssh runs this as a child process, and command lines are visible to
    # `ps` and to EDR on this machine. Same reasoning as vllm-forward below. A
    # name outside sshHosts is refused, never defaulted to another host's token.
    cfAccessSshProxy = pkgs.writeShellScript "cf-access-ssh-proxy" ''
      set -euo pipefail
      case "''${1:-}" in
      ${lib.concatMapStrings (host: ''
        ${host}) env_file=${config.sops.templates."cf-access-ssh-${host}-env".path} ;;
      '') sshHosts}
        *) echo "cf-access-ssh-proxy: unknown host '$1' (known: ${lib.concatStringsSep ", " sshHosts})" >&2; exit 2 ;;
      esac
      source "$env_file"
      export TUNNEL_SERVICE_TOKEN_ID="$CF_ACCESS_SSH_CLIENT_ID"
      export TUNNEL_SERVICE_TOKEN_SECRET="$CF_ACCESS_SSH_CLIENT_SECRET"
      exec ${pkgs.cloudflared}/bin/cloudflared access ssh --hostname "ssh-$1.peterstorm.io"
    '';
  in {
    # `ssh desktop` — and so switch-primary.sh / pi's /switch, which re-run
    # themselves there — and `ssh homelab` (the k3s node: terraform state and
    # kubectl) work from this machine with no LAN route, over the tunnel.
    # HostKeyAlias keeps the known_hosts identity the bare host name no matter
    # which path reaches it, so the same host key is trusted on the LAN too.
    programs.ssh = {
      enable = true;
      enableDefaultConfig = false;
      settings = lib.genAttrs sshHosts (host: {
        hostname = "ssh-${host}.peterstorm.io";
        user = "peterstorm";
        HostKeyAlias = host;
        ProxyCommand = "${cfAccessSshProxy} ${host}";
        # A key made for these hosts alone (authorized_keys.txt), offered
        # exclusively: this laptop's general-purpose ~/.ssh/id_rsa is never sent
        # to, or authorized on, the home servers.
        IdentityFile = "~/.ssh/id_ed25519_homelab";
        IdentitiesOnly = "yes";
      });
    };

    # Keep the Mac awake. Long unattended runs (Loom Wave Gates, Testcontainers
    # suites, agents working overnight) died when the machine idle-slept
    # mid-run: pmset logged "Entering Sleep state due to 'Idle Sleep'" for 959 s
    # in the middle of a 30-minute completion suite. `-s` alone (a system-sleep
    # assertion, honoured only on AC power) did not stop it: pmset still logged
    # "Entering DarkWake state due to 'Idle Sleep'" on AC with the agent
    # running. Idle sleep needs `-i` (PreventUserIdleSystemSleep), which also
    # holds on battery; `-m` keeps the disk awake and `-s` stays for AC. The
    # display still sleeps, and closing the lid still sleeps the machine.
    # caffeinate ships with macOS (/usr/bin), so there is nothing to install.
    launchd.agents.caffeinate = {
      enable = true;
      config = {
        ProgramArguments = [ "/usr/bin/caffeinate" "-i" "-m" "-s" ];
        RunAtLoad = true;
        KeepAlive = true;
        ProcessType = "Background";
      };
    };

    # Fix: sops-nix launchd agent needs /usr/bin in PATH for getconf
    launchd.agents.sops-nix.config.EnvironmentVariables.PATH = lib.mkForce "/usr/bin:/bin:/usr/sbin:/sbin";

    # ~/.m2/settings.xml is the sops-rendered maven-settings template (0400,
    # read:packages PAT only), linked out of the store so the token never lands
    # in /nix/store.
    home.file.".m2/settings.xml".source =
      config.lib.file.mkOutOfStoreSymlink config.sops.templates."maven-settings".path;

    # A hand-written ~/.m2/settings.xml (regular file, not our link) predates
    # this and held the full repo/workflow gh token in plaintext. Delete it
    # before the link check: hm-apply's HOME_MANAGER_BACKUP_EXT would otherwise
    # keep a copy as settings.xml.hm-bak. A no-op once the link is in place.
    home.activation.removeLegacyMavenSettings =
      lib.hm.dag.entryBefore [ "checkLinkTargets" ] ''
        legacy="$HOME/.m2/settings.xml"
        if [ -f "$legacy" ] && [ ! -L "$legacy" ]; then
          $DRY_RUN_CMD rm -f "$legacy"
          echo "maven: removed legacy plaintext $legacy"
        fi
      '';

    home.packages = with pkgs;[
      withSecrets
      wget
      openshift
      kubectl
      discord
      ripgrep
      inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-code
      inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli
      gh
      git
      podman-compose
      podman
      postman
      bruno
      bytecode-viewer
      firefox
      kubeseal
      jq
      bun
      inputs.loom-tui.packages.${pkgs.system}.default

      # Reaching the homelab from this machine. The corporate Cisco Secure
      # Client runs tunnel-all and claims 192.168.0.0/24 outright, so the LAN is
      # unreachable here even when sitting on the home network — a second
      # layer-3 tunnel would just lose the same routing-table fight, and this
      # account has no admin rights to install one anyway. cloudflared sidesteps
      # both: a userspace process speaking HTTPS out through whatever tunnel is
      # up, with no route, no interface and no privilege of its own.
      cloudflared

      # Access-authenticated port forward to the vLLM inference API on
      # `desktop`. Usage: `vllm-forward` (or `vllm-forward 9000` for a different
      # local port), then point any OpenAI-compatible client at
      # http://localhost:8000/v1 — no proxy awareness needed on the client side.
      #
      # The service token comes from sops rather than the shell environment so
      # it is never in scrollback or shell history, and is handed to cloudflared
      # through TUNNEL_SERVICE_TOKEN_* rather than --service-token-* so it does
      # not sit in the process table for the life of the forward. Command-line
      # arguments are world-readable via ps; on an EDR-monitored machine they are
      # also collected telemetry. Same reasoning as the private env file in
      # scripts/inference/deepseek/run-ds4-infernal-invocation-r18.sh.
      (writeShellScriptBin "vllm-forward" ''
        set -euo pipefail
        port="''${1:-8000}"
        source ${config.sops.templates."cf-access-env".path}
        export TUNNEL_SERVICE_TOKEN_ID="$CF_ACCESS_CLIENT_ID"
        export TUNNEL_SERVICE_TOKEN_SECRET="$CF_ACCESS_CLIENT_SECRET"
        echo "vLLM -> http://localhost:$port/v1   (ctrl-c to stop)" >&2
        exec ${cloudflared}/bin/cloudflared access tcp \
          --hostname vllm-tcp.peterstorm.io \
          --url "localhost:$port"
      '')

    ];

    programs.zsh = {
      enable = true;
      shellAliases = {
        ocdev = "source ${config.sops.templates."openshift-env".path} && oc login --web --server=$OC_DEV_SERVER --insecure-skip-tls-verify";
        ocstage = "source ${config.sops.templates."openshift-env".path} && oc login --web --server=$OC_STAGE_SERVER --insecure-skip-tls-verify";
        ocprod = "source ${config.sops.templates."openshift-env".path} && oc login --web --server=$OC_PROD_SERVER --insecure-skip-tls-verify";
        # Add your custom aliases here
      };
      initContent = ''
        # No secrets are sourced here: they load per command via
        # `with-secrets <set> -- <cmd>` (sets: ${secretSetNames}).
        #
        # No GITHUB_TOKEN/GITHUB_ACTOR here, deliberately. Exporting them
        # shell-wide hands the gh token to every process started from a shell,
        # coding agents included; agent-config worms (e.g. AI-Hulud, Dec 2026)
        # harvest exactly such env tokens to push poisoned CLAUDE.md/AGENTS.md
        # files to more repos. Maven gets its GitHub Packages credentials from
        # ~/.m2/settings.xml (server id "github") instead: plain mvn, ./mvnw,
        # IDEs and Loom checks all read it, and a project runner such as
        # alert-bridge's scripts/loom-maven-tests.ts falls back to it when
        # neither variable is set (it refuses only a half-set pair). That file
        # is the sops maven-settings template and carries a read:packages-only
        # PAT, so stealing it cannot push code or edit workflows.

        seal() {
          kubeseal --controller-namespace=sealed-secrets --format=yaml -o yaml < "$1" > "$2"
        }
      '';
    };
  })
) { inherit config lib; }

