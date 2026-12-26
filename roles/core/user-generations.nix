# nix-gc runs as root, and `nix-collect-garbage --delete-older-than` only
# expires generations in the system profile and root's own. Every rebuild also
# adds one to each user's profile (~/.local/state/nix/profiles), and those pin
# store paths forever: about 17G on the homelab by 2026-12-22. Expire them, as
# their owner, right before each GC.
{ config, lib, pkgs, ... }:

let
  retention = "10d"; # same window as nix.gc.options

  # nix-env never deletes the generation in use, whatever its age.
  expireGenerations = pkgs.writeShellApplication {
    name = "expire-user-nix-generations";
    runtimeInputs = [ config.nix.package ];
    text = ''
      retention=$1 profiles=$2 rc=0
      for profile in "$profiles"/profile "$profiles"/home-manager; do
        [ -L "$profile" ] || continue
        nix-env --profile "$profile" --delete-generations "$retention" || rc=1
      done
      exit "$rc"
    '';
  };

  owners = lib.filterAttrs (_: user: user.isNormalUser) config.users.users;
in
{
  systemd.services.expire-user-nix-generations = {
    description = "Expire old generations in users' own Nix profiles";
    # Pulled in by, not required by: if this fails the unit shows as failed
    # and the GC still runs.
    wantedBy = [ "nix-gc.service" ];
    before = [ "nix-gc.service" ];
    serviceConfig.Type = "oneshot";
    script = ''
      rc=0
      ${lib.concatStrings (lib.mapAttrsToList (name: user: ''
        ${pkgs.util-linux}/bin/runuser -u ${lib.escapeShellArg name} -- \
          ${pkgs.coreutils}/bin/env HOME=${lib.escapeShellArg user.home} \
          ${lib.getExe expireGenerations} ${retention} ${lib.escapeShellArg "${user.home}/.local/state/nix/profiles"} || rc=1
      '') owners)}
      exit "$rc"
    '';
  };
}
