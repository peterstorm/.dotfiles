# Hourly drift check of the home routers against scripts/network/routers.json (SSIDs, PSKs, fixed channels and
# widths, the 2.4 GHz FreeBritney split, DHCP reservations, the LAN block). Whichever router answers is checked;
# only one is ever present. Read-only: drift fails the unit (`systemctl --failed`, `journalctl -u
# router-state-check`), and fixing it is a deliberate, manual `apply`, because every band write restarts that
# radio for ~40 s:
#
#   sudo systemd-run --pipe --wait -p EnvironmentFile=$(systemctl show -P EnvironmentFiles router-state-check | cut -d' ' -f1) \
#     $(systemctl show -P ExecStart router-state-check | grep -o '/nix/store/[^ ]*bun') \
#     $(systemctl show -P ExecStart router-state-check | grep -o '/nix/store/[^ ]*main.ts') apply <router>
#
# or from a checkout: scripts/network/router-state.sh apply <router>.
#
# Logins: secrets/hosts/desktop/router.yaml. PSKs: secrets/hosts/desktop/wifi.yaml, declared in ./wifi.nix.
{ config, lib, pkgs, util, ... }:

let
  tool = ../../scripts/network;
in
(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.hostSecret "nr5111-user" "router.yaml" "nr5111_user" { owner = null; group = null; })
    (util.sops.hostSecret "nr5111-password" "router.yaml" "nr5111_admin_password" { owner = null; group = null; })
    (util.sops.hostSecret "ex3600-user" "router.yaml" "ex3600_user" { owner = null; group = null; })
    (util.sops.hostSecret "ex3600-password" "router.yaml" "ex3600_admin_password" { owner = null; group = null; })
  ]
  [
    ({ config }: {
      name = "router-state-env";
      content = ''
        NR5111_USER=${config.sops.placeholder."nr5111-user"}
        NR5111_PASSWORD=${config.sops.placeholder."nr5111-password"}
        EX3600_USER=${config.sops.placeholder."ex3600-user"}
        EX3600_PASSWORD=${config.sops.placeholder."ex3600-password"}
        BREDBAND_PSK=${config.sops.placeholder."bredband-psk"}
        FREEBRITNEY_PSK=${config.sops.placeholder."freebritney-psk"}
      '';
      owner = "root";
      group = "root";
      mode = "0400";
    })
  ]
  {
    systemd.services.router-state-check = {
      description = "Compare the home router with scripts/network/routers.json";
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      environment = {
        HOME = "/tmp";
        BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
      };
      serviceConfig = {
        Type = "oneshot";
        EnvironmentFile = config.sops.templates."router-state-env".path;
        ExecStart = "${pkgs.bun}/bin/bun ${tool}/router-state/main.ts check";
        DynamicUser = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
      };
    };

    systemd.timers.router-state-check = {
      description = "Hourly router drift check";
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "10min";
        OnUnitActiveSec = "1h";
        RandomizedDelaySec = "5min";
      };
    };
  }
) { inherit config lib; }
