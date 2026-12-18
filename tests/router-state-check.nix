# Runs tests/router-state.test.ts in the build sandbox against scripts/network (the desired state in
# routers.json and the tool), so `nix flake check` gates changes to either. Offline: the tests use a fake router.
# Build: nix build .#checks.<system>.router-state
{ pkgs }:
pkgs.runCommand "router-state-check" { nativeBuildInputs = [ pkgs.bun ]; } ''
  mkdir -p tree/tests tree/scripts
  cp -r ${../scripts/network} tree/scripts/network
  cp ${./router-state.test.ts} tree/tests/router-state.test.ts
  cd tree
  HOME=$TMPDIR bun test tests/router-state.test.ts
  touch $out
''
