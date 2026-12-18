# The Shelly Plug M Gen3 the workstation is plugged into keeps no history, only a
# lifetime energy counter. vllm-stats-power-record.py polls it next to the token
# ledger; this module seals its login for that service.
#
# The plug joins only 2.4 GHz `FreeBritney` (WPA2, PSK in
# secrets/hosts/homelab/wifi.yaml). Both routers broadcast that SSID: the old
# Zyxel natively, the 3Bredband NR5111 on its 2.4 GHz radio (split from the
# 5 GHz `3Bredband-1DD1` on 2026-12-18 via its DAL API; both routers' settings
# are declared in scripts/network/routers.json). So the plug needs no reconfiguration when
# the box moves, and the recorder reaches it by mDNS name
# (shellyplugmg3-9070696e53ac.local) instead of a per-router address.
#
# The login is sealed to the desktop's own age key (/var/lib/sops-nix/keys.txt,
# root-only, never committed): secrets/hosts/desktop/shelly.yaml. The template
# renders an EnvironmentFile that only root can read, so the password never
# lands in the Nix store or in the unit file.
{ util, ... }:

{
  imports = [
    (util.sops.mkSecretsAndTemplatesConfig
      [
        (util.sops.hostSecret "shelly-plug-user" "shelly.yaml" "shelly_user" { owner = null; group = null; })
        (util.sops.hostSecret "shelly-plug-password" "shelly.yaml" "shelly_password" { owner = null; group = null; })
      ]
      [
        ({ config }: {
          name = "shelly-plug-env";
          content = ''
            SHELLY_USER=${config.sops.placeholder."shelly-plug-user"}
            SHELLY_PASSWORD=${config.sops.placeholder."shelly-plug-password"}
          '';
          owner = "root";
          group = "root";
          mode = "0400";
        })
      ]
      { })
  ];
}
