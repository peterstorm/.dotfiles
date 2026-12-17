# Runs tests/asus-fan-control-unit.sh in the build sandbox against the fan law and the daemon
# definition it checks, so `nix flake check` gates changes to asus-fan-control.
# Build: nix build .#checks.<system>.asus-fan-control
{ pkgs }:
pkgs.runCommand "asus-fan-control-check" { nativeBuildInputs = [ pkgs.bash pkgs.gawk ]; } ''
  mkdir -p tree/tests tree/machines/desktop/fan-control
  cp ${./asus-fan-control-unit.sh} tree/tests/asus-fan-control-unit.sh
  cp ${../machines/desktop/fan-control/fan-law.sh} tree/machines/desktop/fan-control/fan-law.sh
  cp ${../machines/desktop/default.nix} tree/machines/desktop/default.nix
  bash tree/tests/asus-fan-control-unit.sh
  touch $out
''
