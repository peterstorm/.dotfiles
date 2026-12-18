# Desktop WiFi via NetworkManager declarative profiles.
#
# Only the current 3Bredband-1DD1 connection is declared here. It is pinned to
# the 5 GHz band because on the MediaTek MT7927 a 2.4 GHz association sat for
# five minutes until the bgscan scan/roam started; that scan/roam then hung the
# data path (2026-12-17: cloudflared and SSH dropped while the link stayed
# associated). FreeBritney / FreeBritney5GHz remain imperative profiles in
# /etc/NetworkManager/system-connections so the old router keeps working
# unchanged when the box moves back; leave those files alone.
#
# The 3Bredband router also broadcasts `FreeBritney` on its 2.4 GHz radio (for
# the Shelly plug; see shelly-plug.nix), so both profiles are in range here.
# autoconnect-priority keeps NetworkManager on this 5 GHz profile: at equal
# priority it picked the 2.4 GHz FreeBritney after a radio restart (2026-12-18).
# Behind the old router this SSID is absent, so FreeBritney still wins there.
#
# The pin has no 2.4 GHz fallback: if the router's 5 GHz radio is off or out of
# reach, this profile never associates. That shows as `nmcli -f
# GENERAL.STATE dev show wlp10s0` stuck in "disconnected" with "No network with
# SSID" in `journalctl -u NetworkManager`. Recover over wired (enp11s0/enp12s0,
# always DHCP) or at the console: `nmcli con modify 3Bredband-1DD1 wifi.band ""`
# then `nmcli con up 3Bredband-1DD1` holds until the next rebuild or reboot; drop `band`
# below to make it permanent.
{ config, lib, util, ... }:

(util.sops.mkSecretsAndTemplatesConfig
  [
    (util.sops.hostSecret "bredband-psk" "wifi.yaml" "bredband-psk" { owner = null; group = null; })
  ]
  [
    ({ config }: {
      name = "desktop-wifi-env";
      content = "BREDBAND_PSK=${config.sops.placeholder."bredband-psk"}\n";
      owner = "root";
      group = "root";
      mode = "0400";
    })
  ]
  {
    networking.networkmanager.ensureProfiles = {
      environmentFiles = [ config.sops.templates."desktop-wifi-env".path ];
      profiles."3Bredband-1DD1" = {
        connection = {
          id = "3Bredband-1DD1";
          uuid = "86aee245-cfd4-47ed-9f9a-8a6780a8841a";
          type = "wifi";
          interface-name = "wlp10s0";
          autoconnect = true;
          autoconnect-priority = 10; # above the imperative FreeBritney profiles (0)
        };
        wifi = {
          ssid = "3Bredband-1DD1";
          mode = "infrastructure";
          band = "a"; # 5 GHz only — avoids the 2.4→5 GHz scan/roam stall
        };
        wifi-security = {
          auth-alg = "open";
          key-mgmt = "wpa-psk";
          psk = "$BREDBAND_PSK";
        };
        ipv4.method = "auto";
        ipv6 = {
          addr-gen-mode = "default";
          method = "auto";
        };
      };
    };
  }
) { inherit config lib; }
