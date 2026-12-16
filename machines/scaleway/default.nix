{ inputs, config, lib, pkgs, modulesPath, ... }:
# The chatbot's Scaleway node (Amsterdam): a DEV1-M instance that Terraform creates
# (k8s/terraform-scaleway) and scripts/install-scaleway-node.sh turns into this host with
# nixos-anywhere. It runs the chatbot's Redis; PostgreSQL is Scaleway's managed instance on the
# private network. A server, not a workstation: no `core` role (docker, k3s, terraform, gcc are
# not wanted on a public box), only what is set here and in the `ssh` role.
{
  imports = [
    (modulesPath + "/profiles/qemu-guest.nix")
    inputs.disko.nixosModules.disko
    inputs.sops-nix.nixosModules.sops
    ./disks.nix
  ];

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

  # NetworkManager (lib/host.nix) takes DHCP on both NICs: the public one and the private network
  # the managed PostgreSQL lives on. Scaleway's security group drops the rest first.
  networking.firewall.allowedTCPPorts = [ 22 80 443 ];

  # The chatbot's Redis (chatbot repo, docs/runbooks/deploy.md, "Standing production
  # requirements"): the compliance dead-letter queues hold GDPR accountability data, so writes go
  # to an append-only file and Redis refuses writes rather than evict when memory runs out.
  # Loopback only; the chatbot runs on this host.
  services.redis.servers.chatbot = {
    enable = true;
    bind = "127.0.0.1";
    port = 6379;
    appendOnly = true;
    appendFsync = "everysec";
    settings = {
      maxmemory = "1gb";
      maxmemory-policy = "noeviction";
    };
  };

  # The age identity nixos-anywhere placed (scripts/install-scaleway-node.sh, --extra-files).
  sops.age.keyFile = "/var/lib/sops-nix/keys.txt";
  sops.age.sshKeyPaths = [ ];
  sops.gnupg.sshKeyPaths = [ ];

  # The chatbot's login to the managed database (k8s/terraform-scaleway, scaleway_rdb_user). Owned
  # by root until the chatbot's service user exists; the deploy step hands it over.
  sops.secrets.chatbot_postgres_password = {
    sopsFile = ../../secrets/hosts/scaleway/postgres.yaml;
    key = "chatbot_password";
  };

  environment.systemPackages = with pkgs; [
    git
    htop
    curl
    redis # redis-cli
    postgresql_16 # psql, for the managed instance
  ];

  # The first install's release: never bump this on upgrades (it pins stateful defaults).
  system.stateVersion = lib.mkForce "26.11";
}
