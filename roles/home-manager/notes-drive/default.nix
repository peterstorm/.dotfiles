{ config, pkgs, lib, util, ... }:

# Mirrors the Obsidian vault (~/dev/notes/remotevault) into Google Drive's NotesSync folder so
# the Gemini app can read it, and drains NotesSync/Inbox (Google Docs Gemini writes) into the
# vault's inbox/ collection. The vault is the source of truth; the user timer in
# roles/home-manager/notes-drive owns the run, scripts/notes-drive the decisions.
#
# The OAuth grant is pkshdk@gmail.com's on the client in project 808802399589, published
# 2027-01-01 so its refresh token no longer expires after 7 days. Secrets:
# secrets/users/peterstorm/notes-drive.yaml (notes drive, see secrets/README.md).
let
  tool = ../../../scripts/notes-drive;
in
(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.userSecret "notes-drive-client-id" "notes-drive.yaml" "drive_client_id")
    (util.sops.userSecret "notes-drive-client-secret" "notes-drive.yaml" "drive_client_secret")
    (util.sops.userSecret "notes-drive-refresh-token" "notes-drive.yaml" "drive_refresh_token")
  ]
  [
    {
      name = "notes-drive-env";
      content = ''
        NOTES_DRIVE_CLIENT_ID=${config.sops.placeholder."notes-drive-client-id"}
        NOTES_DRIVE_CLIENT_SECRET=${config.sops.placeholder."notes-drive-client-secret"}
        NOTES_DRIVE_REFRESH_TOKEN=${config.sops.placeholder."notes-drive-refresh-token"}
      '';
    }
  ]
  {
    systemd.user.services.notes-drive = {
      Unit = {
        Description = "Mirror the Obsidian vault to Google Drive and drain the Gemini Inbox";
        After = [ "network-online.target" ];
      };

      Service = {
        Type = "oneshot";
        EnvironmentFile = config.sops.templates."notes-drive-env".path;
        Environment = [ "PATH=${lib.makeBinPath [ pkgs.bun pkgs.coreutils ]}" ];
        ExecStart = "${pkgs.bun}/bin/bun ${tool}/main.ts";
        TimeoutStartSec = "5min";
      };
    };

    systemd.user.timers.notes-drive = {
      Unit = {
        Description = "Timer for the vault ↔ Google Drive mirror";
      };

      Timer = {
        OnBootSec = "2min";
        OnUnitActiveSec = "10min";
        Persistent = true;
      };

      Install = {
        WantedBy = [ "timers.target" ];
      };
    };
  }
) { inherit config lib; }
