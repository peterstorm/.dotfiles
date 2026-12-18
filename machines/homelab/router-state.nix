# Hourly drift check of whichever home router is on against scripts/network/routers.json: the shared address
# plan (LAN block, DHCP reservations) and that router's SSIDs, PSKs, fixed channels and widths.
#
# It runs here because the homelab is always on and always behind the router that is on (the two are never on
# at the same time, and both serve 192.168.0.0/24; see network.nix). Read-only: any non-zero exit fails the unit
# and sends a Telegram alert (failure-alert.nix). The exit says why: 1 drift, 3 unverified (the router's reply
# lacked a field, e.g. after a firmware update), 2 error (no router answering, a login refused, a model
# routers.json does not describe). `journalctl -u router-state-check` has the DRIFT/UNVERIFIED lines.
#
# Fixing drift is a deliberate, manual `apply`, because every band write restarts that radio for ~40 s. From a
# checkout, on any machine with a key that opens secrets/hosts/homelab/:
#
#   scripts/network/router-state.sh plan <router>
#   scripts/network/router-state.sh apply <router>
#
# Secrets: routers.json `secrets` names each environment variable's sops file and key under
# secrets/hosts/homelab/, so the list lives in one place. This module passes on those that are sealed there and
# warns on every rebuild about the rest; a router whose login or PSK is left out cannot be checked, and `check`
# exits 2 ("NR5111_USER is not set") if it is the router that is on.
{ config, lib, pkgs, util, ... }:

let
  tool = ../../scripts/network;
  desired = builtins.fromJSON (builtins.readFile ../../scripts/network/routers.json);
  host = "homelab"; # literal: the secret list shapes this module's attributes, so it cannot depend on config
  named = lib.mapAttrsToList
    (env: source: {
      inherit env;
      inherit (source) file key;
      name = "router-state-${lib.toLower env}";
    })
    desired.secrets;
  isSealed = s: builtins.elem s.key (util.sops.sealedKeys "secrets/hosts/${host}/${s.file}");
  sealed = builtins.filter isSealed named;
  unsealed = builtins.filter (s: !isSealed s) named;
in
(util.sops.mkSecretsAndTemplatesConfig
  (map (s: util.sops.hostSecret s.name s.file s.key { owner = null; group = null; }) sealed)
  [
    ({ config }: {
      name = "router-state-env";
      content = lib.concatMapStrings (s: "${s.env}=${config.sops.placeholder.${s.name}}\n") sealed;
      owner = "root";
      group = "root";
      mode = "0400";
    })
  ]
  {
    warnings = lib.optional (unsealed != [ ]) (
      "router-state-check: not sealed in secrets/hosts/${host}/, so left out: "
      + lib.concatMapStringsSep ", " (s: "${s.env} (${s.file}#${s.key})") unsealed
      + ". A router that needs them cannot be checked; copy them in with the peterstorm key (secrets/README.md)."
    );

    systemd.services.router-state-check = {
      description = "Compare the home router that is on with scripts/network/routers.json";
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      onFailure = [ "failure-alert@%n.service" ];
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
