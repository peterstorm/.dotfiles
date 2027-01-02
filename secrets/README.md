# Secrets Management with SOPS

This directory contains encrypted secrets using [SOPS](https://github.com/getsops/sops) (Secrets OPerationS) with Age encryption. The secrets are automatically decrypted and made available to NixOS and home-manager configurations.

## Directory Structure

```
secrets/
├── common/          # For the operator keys (peterstorm, hansen142) on any machine. No host key opens it, unless .sops.yaml adds one
│   └── fugue-live-e2e.yaml   # state of fugue's live Teams/Entra tests (examples/live-e2e) on the throwaway Microsoft 365 trial tenant (trial ends 2027-01-05): one JSON file per key; also sealed to homelab. See "Fugue live-test state" below
├── hosts/{hostname}/ # Host-specific secrets (NixOS)
│   ├── desktop/
│   │   ├── cloudflared-tunnel.json # the desktop's Cloudflare tunnel credentials
│   │   ├── router.yaml           # nr5111_user, nr5111_admin_password (3Bredband NR5111): the source to copy into homelab/router.yaml (below), then delete; nothing reads it any more
│   │   ├── shelly.yaml           # Shelly Plug login, sealed to the desktop's own age key (/var/lib/sops-nix/keys.txt) so desktop services can read it
│   │   ├── telegram.yaml         # telegram_token: reclaw's bot token (the same value as homelab/reclaw.yaml), for the electricity-price warnings (machines/desktop/electricity-price.nix). Copy it again when the bot token is rotated: see "Copying a secret between files" below
│   │   └── wifi.yaml             # bredband-psk, freebritney-psk: the desktop's NetworkManager profiles (machines/desktop/wifi.nix)
│   ├── homelab/
│   │   ├── cloudflared-tunnel.json # the homelab's Cloudflare tunnel credentials
│   │   ├── cloudflare.yaml       # Terraform's Cloudflare API token (api_token only; read ephemerally)
│   │   ├── cloudflare-ids.yaml   # zone and account ids (identifiers; Terraform may keep these in state)
│   │   ├── fugue.yaml            # the Fugue host for my own DAGs (roles/fugue): admin_token, token_store_keys (JSON: the key under which team tokens are digested), team_token (of the team `home`, made by the host with POST /admin/teams; the merge desk and reclaw use it)
│   │   ├── reclaw.yaml           # reclaw's tokens and logins (roles/reclaw); telegram_token also sends failed-unit alerts (machines/homelab/failure-alert.nix)
│   │   ├── router.yaml           # the home routers' admin logins: ex3600_user/ex3600_admin_password (FreeBritney EX3600-T0), and nr5111_user/nr5111_admin_password (3Bredband NR5111) once copied in (see below); both answer at 192.168.0.1, never at once. For the router-state tool: scripts/network/routers.json `secrets` names every key it reads, machines/homelab/router-state.nix checks hourly
│   │   ├── shelly.yaml           # Shelly Plug (ai-workstation, shellyplugmg3-9070696e53ac.local) login (shelly_user, shelly_password), for reclaw scripts/workstation-power.ts
│   │   └── wifi.yaml             # freebritney-psk, and bredband-psk once copied in: the homelab's NetworkManager profiles (machines/homelab/network.nix) and the router-state tool
│   └── scaleway/                 # the chatbot's node (machines/scaleway, k8s/terraform-scaleway)
│       ├── scw.yaml              # Terraform's project-scoped API key and its project (access_key, secret_key, project_id); operator only, read ephemerally. Sealed by scripts/seal-scaleway-key.sh
│       ├── age-key.yaml          # the node's own age identity (age_key), placed at /var/lib/sops-nix/keys.txt by scripts/install-scaleway-node.sh; operator only. Its public half is &scaleway in .sops.yaml
│       ├── postgres-admin.yaml   # managed PostgreSQL admin password (admin_password); operator only, sent as write-only password_wo
│       ├── postgres.yaml         # the chatbot's database password (chatbot_password); sealed to the node too, sent as write-only password_wo. The chatbot gets it through a ksops secret in k8s/argocd-scaleway/chatbot
│       └── backup.yaml           # the nightly off-region dump (machines/scaleway/backup.nix): the write-only bucket key (s3_access_key, s3_secret_key) and the managed instance's address and CA (db_host, db_port, db_ca). Sealed by scripts/seal-scaleway-backup.sh, after `terraform apply`
└── users/{username}/ # User-specific secrets (home-manager)
    ├── hansen142/
    │   ├── cloudflare-access.yaml, db_secrets.yaml, inference-api.yaml, keycloak.yaml, openshift.yaml # read by roles/home-manager/core-apps/darwin
    │   ├── gemini.yaml           # no module reads it
    │   ├── azure-foundry.yaml    # Azure AI Foundry test project in Hi3G-Infra-Tools / rg-infra-tools-ai (appinsights_connection_string of the `fugue` Application Insights resource that the OpenAI-Infra-PH/proj-default Tracing tab reads; openai_endpoint and openai_api_key of OpenAI-Infra-PH) for running fugue against Foundry; company-only, not sealed to homelab. Exposed as the `azure-foundry-env` template (APPLICATIONINSIGHTS_CONNECTION_STRING, AZURE_OPENAI_ENDPOINT/API_KEY, plus the non-secret AZURE_OPENAI_DEPLOYMENT/MODEL=gpt-4o-mini), loaded with `with-secrets azure-foundry -- <cmd>`. Rotate straight from Azure, never through a terminal: `nix shell nixpkgs#azure-cli -c az cognitiveservices account keys list -g rg-infra-tools-ai -n OpenAI-Infra-PH --subscription Hi3G-Infra-Tools --query key1 -o json | sops set --value-stdin secrets/users/hansen142/azure-foundry.yaml '["openai_api_key"]'`
    │   ├── jira-cloud.yaml       # Atlassian Cloud API token (site = the REST base URL the token works at: https://<site>.atlassian.net, or https://api.atlassian.com/ex/jira/<cloudId> for a scoped token; email; api_token) for reading Jira Cloud; company-only, not sealed to homelab. Exposed as the `jira-cloud-env` template (JIRA_CLOUD_SITE/EMAIL/API_TOKEN), loaded with `with-secrets jira-cloud -- <cmd>`; Basic auth email:token, handed to curl on stdin (`-K -`). Set a value with a hidden prompt: `read -rs v; printf '"%s"' "$v" | sops set --value-stdin secrets/users/hansen142/jira-cloud.yaml '["api_token"]'`
    │   ├── jira.yaml             # pat; company-only, not sealed to homelab. Exposed as the `jira-env` template (JIRA_PAT), loaded with `with-secrets jira -- <cmd>`
    │   ├── portainer.yaml        # Portainer access token for the Flexii Rator Portainer (url = https://portainer.ipr.flexii.dk; api_token, sent as the X-API-Key header) for reading containers, env and logs; company-only, not sealed to homelab. Exposed as the `portainer-env` template (PORTAINER_URL/API_TOKEN), loaded with `with-secrets portainer -- <cmd>`; handed to curl on stdin (`-K -`). Set the token with a hidden prompt: `read -rs v; printf '"%s"' "$v" | sops set --value-stdin secrets/users/hansen142/portainer.yaml '["api_token"]'`
    │   ├── maven.yaml            # classic PAT of peterstorm-oi-flex with ONLY read:packages (github_packages_token), for oister-flexii GitHub Packages; company-only, not sealed to homelab. Rendered as the `maven-settings` template, linked to ~/.m2/settings.xml. Add/rotate it with a hidden prompt, never in argv: `printf '"%s"' "$TOKEN" | sops set --value-stdin secrets/users/hansen142/maven.yaml '["github_packages_token"]'`
    │   └── uptrends.yaml         # alert-bridge's Uptrends API account (api_username, api_password); company-only, not sealed to homelab. Exposed as the `uptrends-env` template (UPTRENDS_API_USERNAME/PASSWORD), the source for the OpenShift SealedSecret
    └── peterstorm/
        ├── gemini.yaml           # no module reads it
        ├── icloud.yaml           # read by roles/home-manager/vdirsyncer
        ├── notes-drive.yaml      # read by roles/home-manager/notes-drive: drive_client_id, drive_client_secret, drive_refresh_token — pkshdk@gmail.com's Drive-scope grant on the OAuth client of project 808802399589 (the same client as reclaw's gmail_client_id/gmail_client_secret; published 2027-01-01 so the grant no longer expires after 7 days)
        ├── notes-mcp.yaml        # read by roles/home-manager/notes-mcp: owner_password (passphrase for /oauth/authorize browser consent), static_token (256-bit Bearer token for CLI/scripts), oauth_client_id / oauth_client_secret (pre-registered confidential OAuth client for manual/enterprise connectors)
        └── personal-github.yaml
```

## Pending: the 3Bredband secrets for the homelab

`nr5111_user`, `nr5111_admin_password` (`desktop/router.yaml`) and `bredband-psk` (`desktop/wifi.yaml`) are sealed
for the desktop only. Until they are copied into `homelab/`, the homelab leaves them out: `lib/sops.nix`
`sealedKeys` reads which keys a file holds (the names are plaintext), so a module can skip an absent key instead of
sops-nix failing the whole activation, and every homelab rebuild prints a warning naming them. Copy them with a key
that opens both directories (the peterstorm key; the host keys each open only their own), from a checkout:

```bash
(set -euo pipefail   # with `copy_secret` from "Copying a secret between files" below
for k in nr5111_user nr5111_admin_password; do
  copy_secret secrets/hosts/desktop/router.yaml "$k" secrets/hosts/homelab/router.yaml "$k"
done
copy_secret secrets/hosts/desktop/wifi.yaml bredband-psk secrets/hosts/homelab/wifi.yaml bredband-psk
git rm secrets/hosts/desktop/router.yaml)
```

Then empty `NOT_YET_SEALED` in `tests/router-state.test.ts` (the test fails until you do), and rebuild the homelab:
the warnings go, `homelab-wifi-bredband` appears and the hourly check can log in to the NR5111.

## Copying a secret between files

The value is never written out or shown. It is read before anything is written: in a plain pipe a failed `sops -d`
gives an empty value, and that would be sealed as if it were the secret.

```bash
copy_secret() {   # source file, its key, destination file, its key
  local v; v=$(sops -d --extract "[\"$2\"]" "$1") || return
  [ -n "$v" ] || { echo "$1: $2 is empty" >&2; return 1; }
  printf '%s' "$v" | jq -Rs . | sops set --value-stdin "$3" "[\"$4\"]"
}
copy_secret secrets/hosts/homelab/reclaw.yaml telegram_token secrets/hosts/desktop/telegram.yaml telegram_token
```

## Fugue live-test state

`common/fugue-live-e2e.yaml` holds what fugue's `examples/live-e2e` kit cannot recreate without a new sign-in: the
tenant's app and user ids and custody keys, the bot's secret, the passwords and authenticator secrets of the test
employee and the second Teams approver,
and two refresh tokens (they expire after about 90 days without use). The realm state is left out: each run makes a
new one. Write the files back outside any repository, where the kit reads them:

```bash
export E2E_STATE=~/.local/state/fugue-live-e2e
(set -euo pipefail; umask 077; mkdir -p "$E2E_STATE"
for k in tenant teams frontend m365 admin_client user_entra approver; do
  f="$E2E_STATE/${k/_/-}.json"   # replaced only by a value that could be read
  sops -d --extract "[\"${k}_json\"]" secrets/common/fugue-live-e2e.yaml > "$f.new"
  mv "$f.new" "$f"
done)
```

## Secrets Terraform reads

Terraform state is plaintext, so a secret is read there only *ephemerally* (`ephemeral "sops_file"`,
which feeds a provider's configuration and is never persisted); an ordinary `data "sops_file"` may
read a file only if every key in it is an identifier (`*_id`). That is why the Cloudflare files are
split. Rules, the test that enforces them, and how to run it from a worktree: "Secrets and Terraform
state" in `k8s/README.md`.

## Supported File Formats
- **`.yaml`** - Key-value secrets (most common)
- **`.env`** - Environment file format  
- **`.json`** - JSON format
- **`.ini`** - INI format

`.sops.yaml` has no rule for other extensions, so `sops -e` refuses them.

## Creating and Encrypting Secrets

### 1. Create a new secret file
```bash
# Create the directory structure
mkdir -p secrets/users/myuser

# Create unencrypted YAML file
cat > secrets/users/myuser/github.yaml << EOF
token: ghp_my_github_token_123
email: user@example.com
username: myuser
EOF
```

### 2. Encrypt with SOPS
```bash
# Encrypt the file in place
sops -e -i secrets/users/myuser/github.yaml

# Or edit an existing encrypted file
sops secrets/users/myuser/github.yaml
```

### 3. Verify encryption
```bash
# File should now contain encrypted content
cat secrets/users/myuser/github.yaml
# Shows: token: ENC[AES256_GCM,data:...,iv:...,tag:...,type:str]
```

## Template-Based Secret Management

This repository uses a template-based approach for managing secrets to ensure they never enter the Nix store.

---

# Template-Based API

## Why Templates?

Templates solve a critical security issue: **secrets never enter the Nix store**.

### The Problem with Direct Secrets
```nix
# ❌ INSECURE: Nix reads the value while it evaluates, and copies it to /nix/store/
programs.git.extraConfig = {
  token = builtins.readFile config.sops.secrets.github-token.path;
};
```

### The Template Solution
```nix
# ✅ SECURE: Templates use placeholders, secrets only exist at runtime
sops.templates."app-config".content = ''
  token = ${config.sops.placeholder."github-token"}  # Placeholder, not actual secret
'';
```

## How Templates Work

1. **Build time**: Only encrypted files and placeholder templates in Nix store ✅
2. **Runtime**: sops-nix renders templates with actual secret values ✅
3. **Result**: Secrets only exist in generated files with proper permissions ✅

## Template API Usage

### Basic Template Configuration

```nix
{ lib, config, pkgs, util, ... }:

(util.sops.mkSecretsAndTemplatesConfig
  # 1. Define secrets (individual decrypted files)
  [
    (util.sops.userSecret "github-token" "github.yaml" "token")
    (util.sops.userSecret "github-email" "github.yaml" "email") 
    (util.sops.commonSecret "org-token" "github-org.yaml" "token")
  ]
  
  # 2. Define templates (rendered config files)
  [
    # Environment file template
    (util.sops.envTemplate "dev-env" {
      GITHUB_TOKEN = "github-token";
      GITHUB_EMAIL = "github-email";
      ORG_TOKEN = "org-token";
    })
    
    # JSON config template
    (util.sops.configTemplate "app-config" ''
      {
        "github": {
          "token": "${config.sops.placeholder."github-token"}",
          "email": "${config.sops.placeholder."github-email"}"
        }
      }
    '')
  ]
  
  # 3. Regular configuration
  {
    home.packages = [ pkgs.git pkgs.jq ];
  }
) { inherit config lib; }
```

### Template Helpers

#### Environment File Templates
Creates a file for a shell to `source` (`with-secrets` does that too), with secret values:
```nix
(util.sops.envTemplate "my-app-env" {
  API_KEY = "api-secret";      # References sops.secrets.api-secret  
  DB_PASS = "database-password"; # References sops.secrets.database-password
})
```

Generates:
```bash
# /run/secrets/rendered/my-app-env (home-manager: ~/.config/sops-nix/secrets/rendered/my-app-env)
export API_KEY='actual_secret_value_here'
export DB_PASS='actual_password_here'
```

A systemd `EnvironmentFile` cannot use it: systemd ignores lines that start with `export`. Write that template out, as
the NixOS example below and `roles/reclaw` do.

#### Config File Templates
Creates configuration files with secret substitution:
```nix
(util.sops.configTemplate "app.ini" ''
  [api]
  key = ${config.sops.placeholder."api-secret"}
'')
```

## Home Manager Template Example

```nix
{ lib, config, pkgs, util, ... }:

(util.sops.mkSecretsAndTemplatesConfig 
  # Secrets
  [
    (util.sops.userSecret "github-token" "personal-github.yaml" "token")
    (util.sops.userSecret "ssh-key" "personal-github.yaml" "ssh_key")
    (util.sops.commonSecret "company-vpn" "company.yaml" "vpn_key")
  ]
  
  # Templates  
  [
    # Development environment
    (util.sops.envTemplate "dev-env" {
      GITHUB_TOKEN = "github-token";
    })
    
    # Git credentials file
    (util.sops.configTemplate "git-credentials" ''
      https://my-user:${config.sops.placeholder."github-token"}@github.com
    '')
    
  ]
  
  # Configuration
  {
    # A key is a file already, so no template: name the path of the decrypted secret.
    programs.ssh = {
      enable = true;
      matchBlocks."github.com" = {
        user = "git";
        identityFile = config.sops.secrets."ssh-key".path;
      };
    };

    programs.git = {
      enable = true;
      extraConfig = {
        # Use rendered template file (contains actual secrets)
        credential.helper = "store --file=${config.sops.templates."git-credentials".path}";
      };
    };
    
    # Script that uses environment template
    home.file."bin/dev-setup".text = ''
      #!/usr/bin/env bash
      # Source the rendered environment file
      source ${config.sops.templates."dev-env".path}
      
      # gh reads GITHUB_TOKEN from the environment, so it needs no `gh auth login` (which refuses while it is set)
      gh repo list
    '';
    home.file."bin/dev-setup".executable = true;
  }
) { inherit config lib; }
```

## NixOS Template Example

```nix
{ lib, config, pkgs, util, ... }:

(util.sops.mkSecretsAndTemplatesConfig
  # Secrets
  [
    (util.sops.hostSecret "api-key" "service.yaml" "api_key" {
      owner = "myservice";
      group = "myservice";
    })
    (util.sops.hostSecret "db-password" "service.yaml" "db_password" {
      owner = "myservice"; 
      group = "myservice";
    })
    (util.sops.hostSecret "ssl-cert" "ssl.yaml" "certificate" {
      owner = "nginx";
      group = "nginx";
    })
    (util.sops.hostSecret "ssl-key" "ssl.yaml" "key" {
      owner = "nginx";
      group = "nginx";
    })
  ]
  
  # Templates
  [
    # Service environment file: plain KEY=value lines for systemd, so not envTemplate
    ({ config }: {
      name = "myservice-env";
      owner = "myservice";
      group = "myservice";
      content = ''
        API_KEY=${config.sops.placeholder."api-key"}
        DATABASE_PASSWORD=${config.sops.placeholder."db-password"}
      '';
    })
    
    # Nginx configuration. A certificate is a file already: name its path. The API key is a value, so it needs a template.
    ({ config }: {
      name = "nginx-ssl-config";
      owner = "nginx";
      group = "nginx";
      content = ''
        server {
          listen 443 ssl;
          ssl_certificate ${config.sops.secrets."ssl-cert".path};
          ssl_certificate_key ${config.sops.secrets."ssl-key".path};

          location /api {
            proxy_pass http://localhost:8080;
            proxy_set_header Authorization "Bearer ${config.sops.placeholder."api-key"}";
          }
        }
      '';
    })
  ]
  
  # Configuration
  {
    users.users.myservice = {
      isSystemUser = true;
      group = "myservice";
    };
    users.groups.myservice = {};

    systemd.services.myservice = {
      description = "My Service with Secure Templates";
      wantedBy = [ "multi-user.target" ];
      
      serviceConfig = {
        Type = "simple";
        User = "myservice";
        Group = "myservice";
        # Use the rendered environment file
        EnvironmentFile = config.sops.templates."myservice-env".path;
        ExecStart = "${pkgs.myservice}/bin/myservice";
      };
    };
    
    services.nginx = {
      enable = true;
      # nginx reads the rendered file when it starts. `builtins.readFile` would read it while Nix evaluates, and copy
      # the API key into the store.
      appendHttpConfig = "include ${config.sops.templates."nginx-ssl-config".path};";
    };
  }
) { inherit config lib; }
```

## Template File Locations

Templates generate files at:
- **NixOS**: `/run/secrets/rendered/{template-name}`
- **Home Manager**: `~/.config/sops-nix/secrets/rendered/{template-name}`

Access via: `config.sops.templates."{template-name}".path`

## Template Security Benefits

✅ **Secrets never in Nix store**
```bash
$ grep -r "actual_secret" /nix/store/  # No results!
```

✅ **Proper file permissions**
```bash
$ ls -la ~/.config/sops-nix/secrets/rendered/
-r-------- 1 user users 123 dev-env
-r-------- 1 user users 456 app-config
```

✅ **Runtime-only secret access**
```bash
$ cat ~/.config/sops-nix/secrets/rendered/dev-env
export GITHUB_TOKEN='ghp_actual_secret_here'  # Only exists at runtime!
```

---

# Migration Guide

## Migrating Existing Configurations

If you have existing direct secret access patterns, convert them to templates for better security:

**Before**:
```nix
# Direct file access - less secure
home.file."script.sh".text = ''
  export TOKEN=$(cat /path/to/secret)
'';
```

**After**:
```nix
# Template-based - secure
(util.sops.mkSecretsAndTemplatesConfig 
  [(util.sops.userSecret "github-token" "github.yaml" "token")]
  [(util.sops.envTemplate "app-env" { TOKEN = "github-token"; })]
  {
    home.file."script.sh".text = ''
      source ${config.sops.templates."app-env".path}
      # TOKEN is now available as environment variable
    '';
  }
) { inherit config lib; }
```

## Testing Template Configuration

### Quick Evaluation Test
Before building, verify templates evaluate correctly:
```bash
# Test template content (should show placeholders, not actual secrets)
nix eval .#nixosConfigurations.hostname.config.sops.templates.template-name.content

# Test template path resolution
nix eval .#homeManagerConfigurations.username.config.sops.templates.template-name.path
```

### Verify Security (No Secrets in Nix Store)
```bash
# Should return no results - templates use placeholders only
nix eval .#nixosConfigurations.hostname.config.sops.templates.template-name.content | grep "actual_secret_value"

# Templates should contain sops placeholders like: <SOPS:hash:PLACEHOLDER>
```

## Troubleshooting

1. **Template not found**: Check that template name matches between definition and usage
2. **Permission denied**: Verify secret ownership matches template usage context  
3. **Placeholder not substituted**: Ensure secret name in placeholder matches secret definition
4. **Build errors**: Run `git add .` to include new secret files before building
5. **Template shows placeholders**: This is correct! Actual values only appear at activation time
6. **Long NixOS builds**: Use `nix eval` to test template configuration before full builds

## Security Best Practices

### 🔒 Always Use Templates When Possible
- Templates ensure secrets never enter the Nix store
- Use legacy API only for edge cases where templates don't work

### 🔑 Proper Secret Organization  
- User-specific: `secrets/users/{username}/`
- Host-specific: `secrets/hosts/{hostname}/`
- Shared: `secrets/common/`

### 🛡️ File Permissions
- Secrets: `0400` (owner read-only)
- Templates: `0400` (owner read-only) 
- Use dedicated service users for system secrets

### 🔄 Operational Security
- Never commit unencrypted secrets to git
- Regularly rotate sensitive credentials  
- Monitor secret access patterns
- Use separate keys per environment/host when possible
