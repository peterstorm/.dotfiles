{ config, pkgs, lib, util, ... }:

# Streamable HTTP MCP server exposing ~/dev/notes/remotevault directly to Gemini
# (and any OAuth 2.1 / Bearer MCP client) at https://notes-mcp.peterstorm.io/mcp.
#
# Bound strictly to 127.0.0.1:8788 so nothing on the LAN can reach it; the homelab-k8s
# cloudflared pod (hostNetwork: true) forwards notes-mcp.peterstorm.io to loopback.
# Application-layer authentication is mandatory on every /mcp call: OAuth 2.1 + PKCE
# (with owner passphrase consent at /oauth/authorize) or a 256-bit static Bearer token.
# Secrets: secrets/users/peterstorm/notes-mcp.yaml (see secrets/README.md).
let
  tool = ../../../scripts/notes-mcp;
in
(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.userSecret "notes-mcp-owner-password" "notes-mcp.yaml" "owner_password")
    (util.sops.userSecret "notes-mcp-static-token" "notes-mcp.yaml" "static_token")
    (util.sops.userSecret "notes-mcp-oauth-client-id" "notes-mcp.yaml" "oauth_client_id")
    (util.sops.userSecret "notes-mcp-oauth-client-secret" "notes-mcp.yaml" "oauth_client_secret")
  ]
  [
    {
      name = "notes-mcp-env";
      content = ''
        NOTES_MCP_OWNER_PASSWORD=${config.sops.placeholder."notes-mcp-owner-password"}
        NOTES_MCP_STATIC_TOKEN=${config.sops.placeholder."notes-mcp-static-token"}
        NOTES_MCP_OAUTH_CLIENT_ID=${config.sops.placeholder."notes-mcp-oauth-client-id"}
        NOTES_MCP_OAUTH_CLIENT_SECRET=${config.sops.placeholder."notes-mcp-oauth-client-secret"}
      '';
    }
  ]
  {
    systemd.user.services.notes-mcp = {
      Unit = {
        Description = "Obsidian vault Streamable HTTP MCP server (OAuth 2.1)";
        After = [ "network-online.target" "sops-nix.service" ];
      };

      Service = {
        Type = "simple";
        EnvironmentFile = config.sops.templates."notes-mcp-env".path;
        Environment = [
          "PATH=${lib.makeBinPath [ pkgs.bun pkgs.coreutils ]}"
          "NOTES_MCP_HOST=127.0.0.1"
          "NOTES_MCP_PORT=8788"
          "NOTES_MCP_ISSUER=https://notes-mcp.peterstorm.io"
        ];
        ExecStart = "${pkgs.bun}/bin/bun ${tool}/main.ts";
        Restart = "on-failure";
        RestartSec = "5s";
        TimeoutStopSec = "10s";
      };

      Install = {
        WantedBy = [ "default.target" ];
      };
    };
  }
) { inherit config lib; }
