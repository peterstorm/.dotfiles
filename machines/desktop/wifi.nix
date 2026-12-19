# Desktop WiFi via NetworkManager declarative profiles: every network the box
# joins, behind either router, is declared here.
#
#   3Bredband router   3Bredband-1DD1   5 GHz  priority 10
#   old Zyxel router   FreeBritney5GHz  5 GHz  priority 10
#   both routers       FreeBritney      2.4 GHz priority 0 (reach fallback)
#
# Both routers serve one address plan (scripts/network/routers.json), so the
# desktop gets its 192.168.0.80 reservation behind either.
#
# Only one router is ever present, so a 5 GHz profile always outranks the
# 2.4 GHz one. That ordering is the point: on the MediaTek MT7927 a 2.4 GHz
# association sat for five minutes until the bgscan scan/roam started; that
# scan/roam then hung the data path (2026-12-17: cloudflared and SSH dropped
# while the link stayed associated). At equal priority NetworkManager picked
# 2.4 GHz FreeBritney after a radio restart (2026-12-18), which the 3Bredband
# router also broadcasts for the Shelly plug (see shelly-plug.nix).
#
# The 5 GHz profiles are pinned to band "a". If a router's 5 GHz radio is off
# or out of reach, only the 2.4 GHz FreeBritney fallback can associate (and
# only where it is broadcast). A stuck link shows as `nmcli -f GENERAL.STATE
# dev show wlp10s0` in "disconnected" with "No network with SSID" in
# `journalctl -u NetworkManager`. Recover over wired (enp11s0/enp12s0, always
# DHCP) or at the console: `nmcli con modify <id> wifi.band ""` then
# `nmcli con up <id>` holds until the next rebuild or reboot.
#
# FreeBritney and FreeBritney5GHz are one router with one PSK
# (secrets/hosts/desktop/wifi.yaml freebritney-psk, the same value as the
# homelab's, which declares the same pair in machines/homelab/network.nix).
{ config, lib, util, ... }:

let
  wifiProfile = { id, uuid, ssid, band ? null, priority, psk }: {
    connection = {
      inherit id uuid;
      type = "wifi";
      interface-name = "wlp10s0";
      autoconnect = true;
      autoconnect-priority = priority;
    };
    wifi = {
      inherit ssid;
      mode = "infrastructure";
    } // lib.optionalAttrs (band != null) { inherit band; };
    wifi-security = {
      auth-alg = "open";
      key-mgmt = "wpa-psk";
      inherit psk;
    };
    ipv4.method = "auto";
    ipv6 = {
      addr-gen-mode = "default";
      method = "auto";
    };
  };
in
(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.hostSecret "bredband-psk" "wifi.yaml" "bredband-psk" { owner = null; group = null; })
    (util.sops.hostSecret "freebritney-psk" "wifi.yaml" "freebritney-psk" { owner = null; group = null; })
  ]
  [
    ({ config }: {
      name = "desktop-wifi-env";
      content = ''
        BREDBAND_PSK=${config.sops.placeholder."bredband-psk"}
        FREEBRITNEY_PSK=${config.sops.placeholder."freebritney-psk"}
      '';
      owner = "root";
      group = "root";
      mode = "0400";
    })
  ]
  {
    networking.networkmanager.ensureProfiles = {
      environmentFiles = [ config.sops.templates."desktop-wifi-env".path ];
      profiles = {
        "3Bredband-1DD1" = wifiProfile {
          id = "3Bredband-1DD1";
          uuid = "86aee245-cfd4-47ed-9f9a-8a6780a8841a";
          ssid = "3Bredband-1DD1";
          band = "a";
          priority = 10;
          psk = "$BREDBAND_PSK";
        };
        FreeBritney5GHz = wifiProfile {
          id = "FreeBritney5GHz";
          uuid = "f46f4346-5420-4350-a689-1d9f85db97b1";
          ssid = "FreeBritney5GHz";
          band = "a";
          priority = 10;
          psk = "$FREEBRITNEY_PSK";
        };
        FreeBritney = wifiProfile {
          id = "FreeBritney";
          uuid = "8d9b262a-a4ae-484e-b504-1153445621e8";
          ssid = "FreeBritney";
          band = "bg";
          priority = 0;
          psk = "$FREEBRITNEY_PSK";
        };
      };
    };
  }
) { inherit config lib; }
