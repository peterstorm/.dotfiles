# Antigravity CLI (`agy`), not the IDE in overlays/antigravity.nix, and the shell function that
# gives it cortex wherever it is started, and its login where that is in a file. Not a global agy plugin: Loom refuses agy as a subagent
# backend while there is one. Tested by tests/agy.nix.
#
# Needs core-apps/claude, which clones cortex. That role never pulls: after a change to cortex's
# agy-install, update the checkout on each machine before applying one here that relies on it.
{ config, lib, pkgs, inputs, ... }:
let
  claude = config.dotfiles.claude;
  agyFunction = builtins.replaceStrings [ "@cortex@" ] [ (lib.escapeShellArg "${claude.pluginsDir}/cortex") ]
    (builtins.readFile ./agy.sh);
in
{
  assertions = [{
    assertion = builtins.elem "cortex" claude.plugins;
    message = "core-apps/agy installs cortex from its checkout, which core-apps/claude clones only while dotfiles.claude.plugins names it.";
  }];

  home.packages = [ inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli ];

  # Each applies only where that shell is enabled: bash on the NixOS hosts, zsh on the work Mac.
  programs.bash.initExtra = agyFunction;
  programs.zsh.initContent = agyFunction;
}
