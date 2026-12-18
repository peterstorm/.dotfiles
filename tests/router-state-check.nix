# Runs tests/router-state.test.ts in the build sandbox against scripts/network (the desired state in
# routers.json and the tool), so `nix flake check` gates changes to either. Offline: the tests use a fake router.
# The homelab's two sops files come along encrypted: the test reads only their key names, to prove every secret
# routers.json names is sealed where the hourly check runs.
# Build: nix build .#checks.<system>.router-state
{ pkgs }:
pkgs.runCommand "router-state-check" { nativeBuildInputs = [ pkgs.bun ]; } ''
  mkdir -p tree/tests tree/scripts tree/secrets/hosts/homelab
  cp -r ${../scripts/network} tree/scripts/network
  cp ${../secrets/hosts/homelab/router.yaml} tree/secrets/hosts/homelab/router.yaml
  cp ${../secrets/hosts/homelab/wifi.yaml} tree/secrets/hosts/homelab/wifi.yaml
  cp ${./router-state.test.ts} tree/tests/router-state.test.ts
  cd tree
  HOME=$TMPDIR bun test tests/router-state.test.ts
  touch $out
''
