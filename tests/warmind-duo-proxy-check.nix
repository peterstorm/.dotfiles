# Runs tests/warmind-duo-proxy-unit.py in the build sandbox (loopback only: a mock Flare and the
# proxy on ephemeral ports), so `nix flake check` gates changes to the WARMIND DUO proxy.
# Build: nix build .#checks.<system>.warmind-duo-proxy
{ pkgs }:
pkgs.runCommand "warmind-duo-proxy-check" { nativeBuildInputs = [ pkgs.python3 ]; } ''
  mkdir -p tree/tests tree/scripts/inference/shared
  cp ${./warmind-duo-proxy-unit.py} tree/tests/warmind-duo-proxy-unit.py
  cp ${../scripts/inference/shared/warmind_duo_proxy.py} \
    tree/scripts/inference/shared/warmind_duo_proxy.py
  python3 -I tree/tests/warmind-duo-proxy-unit.py
  touch $out
''
