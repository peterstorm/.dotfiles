# Antigravity CLI (`agy`), not the IDE in overlays/antigravity.nix, and the shell function that
# gives it cortex wherever it is started. Not a global agy plugin: Loom refuses agy as a subagent
# backend while there is one. Tested by tests/agy.nix.
{ pkgs, inputs, ... }:
let
  agyFunction = builtins.readFile ./agy.sh;
in
{
  home.packages = [ inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli ];

  # Each applies only where that shell is enabled: bash on the NixOS hosts, zsh on the work Mac.
  programs.bash.initExtra = agyFunction;
  programs.zsh.initContent = agyFunction;
}
