# Runs tests/notes-mcp.test.ts in the build sandbox against scripts/notes-mcp, so
# `nix flake check` gates the MCP server's vault safety, OAuth 2.1 flow, and protocol.
# Offline: uses temp directories and in-process Request/Response calls.
# Build: nix build .#checks.<system>.notes-mcp
{ pkgs }:
pkgs.runCommand "notes-mcp-check" { nativeBuildInputs = [ pkgs.bun ]; } ''
  mkdir -p tree/tests tree/scripts
  cp -r ${../scripts/notes-mcp} tree/scripts/notes-mcp
  cp ${./notes-mcp.test.ts} tree/tests/notes-mcp.test.ts
  cd tree
  HOME=$TMPDIR bun test tests/notes-mcp.test.ts
  touch $out
''
