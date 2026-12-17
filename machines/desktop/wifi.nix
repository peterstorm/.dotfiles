# Desktop WiFi via NetworkManager declarative profiles.
#
# Only the current 3Bredband-1DD1 connection is declared here. It is pinned to
# the 5 GHz band because on the MediaTek MT7927 a 2.4 GHz association sat for
# five minutes until the bgscan scan/roam started; that scan/roam then hung the
# data path (2026-12-17: cloudflared and SSH dropped while the link stayed
# associated). FreeBritney / FreeBritney5GHz remain imperative profiles in
# /etc/NetworkManager/system-connections so the old router keeps working
# unchanged when the box moves back; leave those files alone.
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
