# The desktop's own Cloudflare tunnel: WARP-enrolled devices (the phone) reach
# the desktop at 192.168.0.80 from anywhere, whatever network the desktop
# itself is plugged into.
#
# Why its own tunnel: every other path to the desktop rides the homelab's k8s
# tunnel (k8s/argocd-homelab/cloudflared), which reaches 192.168.0.80 across the
# home LAN. That dies when the desktop leaves the LAN or the homelab is off.
# This tunnel dials out from the desktop, so it works from any network.
#
# How 192.168.0.80 stays the address everywhere:
#   - Cloudflare routes 192.168.0.80/32 to THIS tunnel. The homelab tunnel
#     keeps 192.168.0.0/24; the more specific /32 wins for this one address.
#   - The desktop holds 192.168.0.80/32 on a dummy interface (desktop-vip), so
#     cloudflared's dial to 192.168.0.80:22 lands on the local sshd (via lo,
#     which the firewall trusts) even when the LAN address is 192.168.1.x.
#   - Back on the home LAN, DHCP also puts 192.168.0.80/24 on the NIC. Same host,
#     two interfaces, no conflict: the dummy is attached to no link, so it
#     answers no ARP probe and NetworkManager's duplicate-address check never
#     sees it. Nothing has to be switched off when the desktop moves back.
#
# NOT in terraform yet: the tunnel and the 192.168.0.80/32 route were created
# with `cloudflared tunnel create desktop` / `cloudflared tunnel route ip add`
# on 2026-12-15 while the homelab (which holds terraform state) was off. Import
# them into k8s/terraform-homelab/cloudflare when it is back — see
# docs/plans/2026-12-15-desktop-tunnel.md.
#
# Credentials: secrets/hosts/desktop/cloudflared-tunnel.json, sealed to the
# desktop's age key, rendered root-only and handed to the DynamicUser service
# via LoadCredential by the upstream module.
{ config, pkgs, util, ... }:

let
  tunnelId = "79ad6bcc-612f-4240-bf9a-2af2b7910143";
  vip = "192.168.0.80";
in
{
  imports = [
    (util.sops.mkSecretsAndTemplatesConfig
      [
        (util.sops.hostSecret "desktop-tunnel-account" "cloudflared-tunnel.json" "AccountTag" { format = "json"; owner = null; group = null; })
        (util.sops.hostSecret "desktop-tunnel-secret" "cloudflared-tunnel.json" "TunnelSecret" { format = "json"; owner = null; group = null; })
        (util.sops.hostSecret "desktop-tunnel-id" "cloudflared-tunnel.json" "TunnelID" { format = "json"; owner = null; group = null; })
      ]
      [
        ({ config }: {
          name = "desktop-tunnel-credentials";
          content = builtins.toJSON {
            AccountTag = config.sops.placeholder."desktop-tunnel-account";
            TunnelSecret = config.sops.placeholder."desktop-tunnel-secret";
            TunnelID = config.sops.placeholder."desktop-tunnel-id";
          };
          owner = "root";
          group = "root";
          mode = "0400";
        })
      ]
      { })
  ];

  services.cloudflared = {
    enable = true;
    tunnels.${tunnelId} = {
      credentialsFile = config.sops.templates."desktop-tunnel-credentials".path;
      # WARP-to-tunnel only: no public hostnames. Everything reachable through
      # this tunnel is reachable only by devices enrolled in Zero Trust.
      warp-routing.enabled = true;
      default = "http_status:404";
    };
  };

  # Every WARP connection reaches sshd from ${vip} itself (cloudflared dials it
  # locally), so OpenSSH's per-source penalties treat all WARP clients as one
  # source: one client's failed or idle-timed-out attempts (ShadowTerm opens
  # spare parallel connections that time out) blocked the next login for
  # everyone (2026-12-15: "drop connection ... penalty: exceeded
  # LoginGraceTime"). Exempt it. Only Zero Trust-enrolled devices reach the
  # tunnel and passwords are off; every other source keeps the penalties.
  services.openssh.settings.PerSourcePenaltyExemptList = vip;

  # The stable address WARP clients use. Not managed by NetworkManager, never
  # announced by avahi (server.allow-interfaces lists the real NICs only).
  networking.networkmanager.unmanaged = [ "desktop-vip" ];
  systemd.services.desktop-vip = {
    description = "Hold ${vip}/32 on a dummy interface for WARP clients";
    wantedBy = [ "multi-user.target" ];
    before = [ "cloudflared-tunnel-${tunnelId}.service" ];
    path = [ pkgs.iproute2 ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      ip link show desktop-vip >/dev/null 2>&1 || ip link add desktop-vip type dummy
      ip addr replace ${vip}/32 dev desktop-vip
      ip link set desktop-vip up
    '';
    preStop = "ip link del desktop-vip || true";
  };
}
