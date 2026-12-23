{ inputs, config, lib, pkgs, modulesPath, ... }:
# The chatbot's Scaleway node (Amsterdam): a DEV1-L instance that Terraform creates
# (k8s/terraform-scaleway) and scripts/install-scaleway-node.sh turns into this host with
# nixos-anywhere. It is a single-node k3s cluster like the homelab (roles/k3s; Cilium and Argo CD
# in ./k3s.nix), and everything the chatbot runs, Redis included, is an Argo CD app under
# k8s/argocd-scaleway. PostgreSQL is Scaleway's managed instance on the private network. A server,
# not a workstation: no `core` role (docker, terraform, gcc are not wanted on a public box).
let
  network = builtins.fromJSON (builtins.readFile ./network.json);
in
{
  imports = [
    (modulesPath + "/profiles/qemu-guest.nix")
    inputs.disko.nixosModules.disko
    ./disks.nix
    ./k3s.nix
    ./backup.nix
  ];

  # The reserved private address (network.json, shared with k8s/terraform-scaleway/network.tf).
  dotfiles.k3s.nodeAddress = network.node_address;

  boot.loader.grub = {
    enable = true;
    efiSupport = true;
    # No NVRAM writes: a cloud instance's firmware variables do not survive a reboot reliably, so
    # GRUB goes to the removable path (EFI/BOOT/BOOTX64.EFI) that any UEFI finds on its own.
    efiInstallAsRemovable = true;
  };

  nix = {
    package = pkgs.nixVersions.latest;
    extraOptions = "experimental-features = nix-command flakes";
    gc = {
      automatic = true;
      options = "--delete-older-than 10d";
    };
    # nixos-anywhere --build-on remote and later `nixos-rebuild --target-host` push closures as
    # peterstorm.
    settings.trusted-users = [ "root" "peterstorm" ];
  };

  time.timeZone = "Europe/Copenhagen";
  i18n.defaultLocale = "en_US.UTF-8";

  users.mutableUsers = false;
  # Key-only, and on a public host the shared initial password (lib/user.nix) must not open the
  # serial console either: lock it.
  users.users.peterstorm = {
    initialPassword = lib.mkForce null;
    hashedPassword = "!";
  };
  security.sudo.wheelNeedsPassword = false;

  # NetworkManager (lib/host.nix) takes DHCP on both NICs: the public one and the private network,
  # where IPAM hands out the reserved node address. k3s binds that address, so it waits for it.
  # The NixOS firewall is off (roles/k3s: it breaks Cilium); Scaleway's security group is the
  # firewall, open on 22, 80 and 443 only.
  systemd.services.k3s = {
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
  };

  # The age identity nixos-anywhere placed (scripts/install-scaleway-node.sh, --extra-files) has two
  # readers: sops-nix, for the backup job's secrets (./backup.nix), and roles/k3s, which copies it into
  # the argocd namespace for ksops to decrypt k8s/argocd-scaleway (.sops.yaml: &scaleway).

  environment.systemPackages = with pkgs; [
    git
    htop
    curl
    kubectl
    postgresql_16 # psql, for the managed instance
  ];

  environment.variables.KUBECONFIG = "/etc/rancher/k3s/k3s.yaml";

  # The first install's release: never bump this on upgrades (it pins stateful defaults).
  system.stateVersion = lib.mkForce "27.05";
}
