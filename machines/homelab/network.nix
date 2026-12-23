# Homelab network identity, declared. The router sits out of cable reach, so
# the node must keep its addresses on Wi-Fi alone and take the cable back
# without a fight when it is plugged in.
#
# Invariants (everything else in the repo assumes them):
#   192.168.0.28  node identity — k3s --node-ip/--advertise-address
#                 (roles/k3s, set in default.nix), Cilium k8sServiceHost, cloudflared origins,
#                 SSH aliases. Held by BOTH NICs at once.
#   192.168.0.29  transmission Service externalIP (SOCKS :1080 / HTTP :3128,
#                 k8s/argocd-homelab/transmission). Held by Wi-Fi.
#
# Ethernet is preferred while plugged (route metric 50 vs NetworkManager's
# Wi-Fi default 600); unplugging it leaves .28 already up on Wi-Fi, so the
# only cost is the router re-learning .28's MAC (measured < 7 s of IPv4).
#
# ipv4.dad-timeout = 0 on every profile: NetworkManager's address-conflict
# probe sees the *other NIC of this same host* answering for .28 and refuses
# the address — that is what left eno1 without IPv4 on replug (2026-11-23).
#
# The router reservations (.28 -> eno1 MAC, .29 -> wlp3s0 MAC) keep both
# addresses away from other DHCP clients; Wi-Fi does not ask DHCP for them.
#
# Two routers, never on at the same time, one address plan
# (scripts/network/routers.json `addressPlan`): the FreeBritney Zyxel EX3600
# and the 3Bredband Zyxel NR5111 both serve 192.168.0.1 with the same pool and
# reservations, so these static addresses and the gateway hold behind either.
# The profiles:
#
#   FreeBritney5GHz   5 GHz    EX3600   priority 10
#   3Bredband-1DD1    5 GHz    NR5111   priority 10
#   FreeBritney       2.4 GHz  both     priority 0 (reach fallback)
#
# Only one router is ever on, so a 5 GHz profile always outranks the 2.4 GHz
# one. The NR5111 must have been renumbered onto the plan before it is the
# router that is on (`scripts/network/router-state.sh renumber 3bredband
# https://192.168.1.1`, run from the desktop, a DHCP client): on its factory
# 192.168.1.0/24 these static addresses have no gateway.
#
# homelab-wifi-bredband exists only once bredband-psk is sealed in
# secrets/hosts/homelab/wifi.yaml (until then every rebuild warns): sops-nix
# would fail the whole activation on the missing key.
# See vault: homelab/network/zyxel-ex3600-router-migration.
{ config, lib, util, ... }:

let
  gateway = "192.168.0.1";
  # The path names the host literally: the secret list shapes this module's attributes, so it cannot depend on config.
  bredbandSealed = builtins.elem "bredband-psk" (util.sops.sealedKeys "secrets/hosts/homelab/wifi.yaml");

  wifiProfile = { id, ssid, priority, psk }: {
    connection = {
      inherit id;
      type = "wifi";
      interface-name = "wlp3s0";
      autoconnect = true;
      autoconnect-priority = priority;
    };
    wifi = {
      inherit ssid;
      mode = "infrastructure";
    };
    wifi-security = {
      key-mgmt = "wpa-psk";
      inherit psk; # "$NAME", envsubst'd from the sops template below
    };
    ipv4 = {
      method = "manual";
      # address1 is primary: it is the source address for the subnet route.
      address1 = "192.168.0.28/24,${gateway}";
      address2 = "192.168.0.29/24";
      dns = "${gateway};";
      dns-search = "home;";
      dad-timeout = 0;
    };
    ipv6.method = "auto";
  };
in
(util.sops.mkSecretsAndTemplatesConfig
  ([
    (util.sops.hostSecret "freebritney-psk" "wifi.yaml" "freebritney-psk" { owner = null; group = null; })
  ]
  ++ lib.optional bredbandSealed
    (util.sops.hostSecret "bredband-psk" "wifi.yaml" "bredband-psk" { owner = null; group = null; }))
  [
    {
      # systemd EnvironmentFile for NetworkManager-ensure-profiles.
      name = "networkmanager-wifi-env";
      content = "FREEBRITNEY_PSK=${config.sops.placeholder."freebritney-psk"}\n"
        + lib.optionalString bredbandSealed "BREDBAND_PSK=${config.sops.placeholder."bredband-psk"}\n";
      owner = "root";
      group = "root";
      mode = "0400";
    }
  ]
  {
    warnings = lib.optional (!bredbandSealed)
      "homelab-wifi-bredband left out: bredband-psk is not sealed in secrets/hosts/homelab/wifi.yaml (copy it in with the peterstorm key, secrets/README.md).";

    networking.networkmanager.ensureProfiles = {
      environmentFiles = [ config.sops.templates."networkmanager-wifi-env".path ];
      profiles = {
        homelab-wifi-5g = wifiProfile { id = "homelab-wifi-5g"; ssid = "FreeBritney5GHz"; priority = 10; psk = "$FREEBRITNEY_PSK"; };
        homelab-wifi-2g = wifiProfile { id = "homelab-wifi-2g"; ssid = "FreeBritney"; priority = 0; psk = "$FREEBRITNEY_PSK"; };
      } // lib.optionalAttrs bredbandSealed {
        homelab-wifi-bredband = wifiProfile { id = "homelab-wifi-bredband"; ssid = "3Bredband-1DD1"; priority = 10; psk = "$BREDBAND_PSK"; };
      } // {

        homelab-wired = {
          connection = {
            id = "homelab-wired";
            type = "ethernet";
            interface-name = "eno1";
            autoconnect = true;
          };
          ipv4 = {
            method = "auto"; # the router's reservation hands eno1 .28
            route-metric = 50;
            dad-timeout = 0;
          };
          ipv6.method = "auto";
        };
      };
    };
  }
) { inherit config lib; }
