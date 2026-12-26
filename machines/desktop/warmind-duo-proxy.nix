# The WARMIND endpoint of the DUO primaries (duo, nano, glimmer): :8002 in front of Flare on :8000.
#
# A DUO core serves a stock model and its WARMIND variant from one set of weights, chosen per
# request by `core_parameters.steering_scale` (absent or 0.0 = stock, 1.0 = WARMIND).
# ARTEX's profile carries only a model id and a base URL and Pi only a provider and a model id,
# so neither can send that field: this proxy adds it (steering_scale 1.0 unless the caller set
# one) and advertises the WARMIND id of the core that serves. Pointing a client at :8002 instead of
# :8000 switches it to WARMIND; nothing reloads.
#
# Always running, and safe to be: it answers 503 unless :8000 serves one of the DUO ids below,
# so while another primary serves it never passes that model off as WARMIND. It depends on
# nothing that only exists after manual steps (no dataset, no container, no key file): the
# caller's own Authorization goes through to Flare.
#
# Not in VLLM_METRICS_URLS (default.nix): /metrics passes through to Flare's own counters,
# which :8000 already records, so scraping :8002 would count every token twice.
#
# Plan: docs/plans/2026-12-18-warmind-duo-switching.md.
# Script and tests: scripts/inference/shared/warmind_duo_proxy.py,
# tests/warmind-duo-proxy-unit.py (flake check warmind-duo-proxy).
{ pkgs, ... }:
{
  systemd.services.warmind-duo-proxy = {
    description = "WARMIND endpoint (:8002) of the DUO Flare servers";
    wantedBy = [ "multi-user.target" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    serviceConfig = {
      Type = "simple";
      ExecStart = builtins.concatStringsSep " " [
        "${pkgs.python3}/bin/python3 -I"
        "${../../scripts/inference/shared/warmind_duo_proxy.py}"
        "--listen 0.0.0.0:8002"
        "--upstream 127.0.0.1:8000"
        "--model deepseek-v4.1-flash-1214-duo-tp2=warmind-1214-duo-tp2"
        "--model nemochonk-nano-95b-duo-tp1=warmind-nano-95b-duo-tp1"
        "--model muse-glimmer-1.5-30b-duo-tp1=warmind-glimmer-30b-duo-tp1"
        "--steering-scale 1.0"
      ];
      Restart = "always";
      RestartSec = "5s";
      DynamicUser = true;
      UMask = "0077";
      CapabilityBoundingSet = "";
      AmbientCapabilities = "";
      RestrictAddressFamilies = [ "AF_INET" "AF_INET6" ];
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectKernelLogs = true;
      ProtectControlGroups = true;
      ProtectClock = true;
      ProtectHostname = true;
      ProtectProc = "invisible";
      ProcSubset = "pid";
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      LockPersonality = true;
      MemoryDenyWriteExecute = true;
      SystemCallArchitectures = "native";
      SystemCallFilter = [ "@system-service" "~@privileged" "~@resources" ];
    };
  };
}
