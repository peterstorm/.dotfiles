# Runs tests/warmind-duo-proxy-unit.py in the build sandbox (loopback only: a mock Flare and the
# proxy on ephemeral ports), so `nix flake check` gates changes to the WARMIND DUO proxy.
# Build: nix build .#checks.<system>.warmind-duo-proxy
{ pkgs }:
pkgs.runCommand "warmind-duo-proxy-check" { nativeBuildInputs = [ pkgs.python3 ]; } ''
  mkdir -p tree/tests tree/scripts/inference/deepseek/ds41-1214-duo
  cp ${./warmind-duo-proxy-unit.py} tree/tests/warmind-duo-proxy-unit.py
  cp ${../scripts/inference/deepseek/ds41-1214-duo/warmind_duo_proxy.py} \
    tree/scripts/inference/deepseek/ds41-1214-duo/warmind_duo_proxy.py
  python3 -I tree/tests/warmind-duo-proxy-unit.py
  python3 -I tree/scripts/inference/deepseek/ds41-1214-duo/warmind_duo_proxy.py --self-test
  touch $out
''
