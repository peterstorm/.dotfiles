# Runs tests/notes-drive.test.ts in the build sandbox against scripts/notes-drive, so
# `nix flake check` gates the mirror's pure decisions. Offline: no Drive, no vault.
# Build: nix build .#checks.<system>.notes-drive
{ pkgs }:
pkgs.runCommand "notes-drive-check" { nativeBuildInputs = [ pkgs.bun ]; } ''
  mkdir -p tree/tests tree/scripts
  cp -r ${../scripts/notes-drive} tree/scripts/notes-drive
  cp ${./notes-drive.test.ts} tree/tests/notes-drive.test.ts
  cd tree
  HOME=$TMPDIR bun test tests/notes-drive.test.ts
  touch $out
''
