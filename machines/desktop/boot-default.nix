{ pkgs, config, ... }:
# The unattended boot is always the newest generation's headless entry
# (scripts/boot-default-headless.sh has the why and the incident history).
#
# Enforced from NixOS itself rather than from one apply script: the bootloader
# installer runs on every path that installs a generation (system-apply.sh,
# plain `nixos-rebuild`, a manual `switch-to-configuration boot`, and an apply
# of the graphical specialisation, which inherits this), and the boot-time unit
# undoes a `d` pressed in the boot menu after one boot. No EFI pin is kept:
# loader.conf, which the installer rewrites every time, is the only default.
let
  esp = config.boot.loader.efi.efiSysMountPoint;

  bootPinEntry = pkgs.writeShellApplication {
    name = "boot-pin-entry.sh";
    runtimeInputs = [ pkgs.coreutils pkgs.gnused ];
    text = builtins.readFile ../../scripts/boot-pin-entry.sh;
  };

  bootDefaultHeadless = pkgs.writeShellApplication {
    name = "boot-default-headless";
    runtimeInputs = [ bootPinEntry pkgs.coreutils pkgs.gnused pkgs.gawk config.systemd.package ];
    text = builtins.readFile ../../scripts/boot-default-headless.sh;
  };

  setBootDefault = "${bootDefaultHeadless}/bin/boot-default-headless ${esp}";
in
{
  # Runs after the builder has written the entries and loader.conf; a failure
  # fails the install, so a default that cannot be established is loud.
  boot.loader.systemd-boot.extraInstallCommands = setBootDefault;

  systemd.services.boot-default-headless = {
    description = "Point the boot default at the newest generation's headless entry";
    wantedBy = [ "multi-user.target" ];
    unitConfig.RequiresMountsFor = esp;
    serviceConfig = {
      Type = "oneshot";
      ExecStart = setBootDefault;
    };
  };
}
