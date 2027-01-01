# Antigravity CLI (`agy`), not the IDE in overlays/antigravity.nix, and the Home Manager
# activation steps that install MCP-free global plugins under ~/.gemini/config/plugins/
# (cortex, loom, and obsidian). Loom ADR-0232 / ADR-0233 admit global agy plugins without
# mcp_config.json (real directories, never symlinks) beside its agy subagents, so no
# per-directory shell wrapper is needed. Tested by tests/agy.nix.
#
# Needs core-apps/claude, which clones cortex, loom, and obsidian. That role never pulls:
# after a change to commands, agents, hooks, or a plugin's agy-install, update the checkout
# on each machine and re-run activation (or `loom-agy-sync` for Loom).
{ config, lib, pkgs, inputs, ... }:
let
  claude = config.dotfiles.claude;
  hasCortex = builtins.elem "cortex" claude.plugins;
  hasLoom = builtins.elem "loom" claude.plugins;
  hasObsidian = builtins.elem "obsidian" claude.plugins;
  cortexDir = "${claude.pluginsDir}/cortex";
  loomDir = "${claude.pluginsDir}/loom";
  loomAgySyncAlias = "(cd ${lib.escapeShellArg loomDir} && ./scripts/sync-agy-plugin.sh)";

  # Outside SSH, agy looks for its login in the desktop keyring alone, and asks for it again on a machine
  # without one. A login over SSH is in this file. The file wins over a login in the keyring: remove it to
  # go back to that one. This is the program itself, because Loom and scripts use it directly.
  agy = pkgs.writeShellScriptBin "agy" ''
    if [ -s "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified" ]; then
      export AGY_CLI_FORCE_FILE_TOKEN_STORAGE="''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-true}"
    fi
    exec ${inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli}/bin/agy "$@"
  '';
in
{
  assertions = [{
    assertion = hasCortex || hasLoom || hasObsidian;
    message = "core-apps/agy installs cortex, loom, and/or obsidian from their checkouts, which core-apps/claude clones only while dotfiles.claude.plugins names at least one of them.";
  }];

  home.packages = [ agy ];

  # Re-render Loom's global agy plugin after pulling Loom (parallels loom-sync for Pi).
  # Each applies only where that shell is enabled: bash on the NixOS hosts, zsh on the work Mac.
  programs.bash.shellAliases = lib.optionalAttrs hasLoom { loom-agy-sync = loomAgySyncAlias; };
  programs.zsh.shellAliases = lib.optionalAttrs hasLoom { loom-agy-sync = loomAgySyncAlias; };

  home.activation =
    lib.optionalAttrs (hasCortex || hasLoom) {
      # Install cortex and/or loom as MCP-free global plugins under ~/.gemini/config/plugins/.
      # Runs after claudePluginsWorkspace, which clones the repos. Wrapped in a subshell so
      # PATH and local variables stay isolated from Home Manager's activation shell while
      # still inheriting unexported DRY_RUN (checked with `[[ -v DRY_RUN ]]` like HM's run).
      installAgyPlugins = lib.hm.dag.entryAfter [ "writeBoundary" "claudePluginsWorkspace" ] ''
        (
          export PATH="${lib.makeBinPath [ pkgs.bun pkgs.git pkgs.coreutils ]}''${PATH:+:$PATH}"
          if [[ -v DRY_RUN ]]; then
            echo "agy: dry-run — skipping global cortex/loom plugin install"
          else
            ${lib.optionalString hasCortex ''
            cortexDir=${lib.escapeShellArg cortexDir}
            if [ -f "$cortexDir/engine/src/cli.ts" ]; then
              (cd / && bun --cwd=/ "$cortexDir/engine/src/cli.ts" agy-install --global </dev/null >/dev/null) \
                || echo "agy: WARNING — cortex global plugin install failed; is $cortexDir up to date?" >&2
            else
              echo "agy: no cortex checkout at $cortexDir — skipping global plugin install" >&2
            fi
            ''}${lib.optionalString hasLoom ''
            loomDir=${lib.escapeShellArg loomDir}
            if [ -f "$loomDir/engine/src/cli.ts" ]; then
              (cd / && unset LOOM_SESSION_DIRECTORY LOOM_STATE_PATH && bun --cwd=/ "$loomDir/engine/src/cli.ts" helper agy-install --global </dev/null >/dev/null) \
                || echo "agy: WARNING — loom global plugin install failed; run 'loom-agy-sync' once $loomDir is up to date" >&2
            else
              echo "agy: no loom checkout at $loomDir — skipping global plugin install" >&2
            fi
            ''}
          fi
        )
      '';
    }
    // {
      # Install (or prune) the generated MCP-free obsidian plugin under ~/.gemini/config/plugins/obsidian
      # whenever dotfiles.claude.plugins includes "obsidian" (so machines without the vault, such as
      # hansen142, do not carry it). Runs after claudePluginsWorkspace, which clones the repo.
      # Wrapped in a subshell so PATH and local variables stay isolated from Home Manager's activation
      # shell while still inheriting unexported DRY_RUN (checked with `[[ -v DRY_RUN ]]` like HM's run).
      agyObsidian = lib.hm.dag.entryAfter [ "writeBoundary" "claudePluginsWorkspace" ] (
        if hasObsidian then ''
          (
            export PATH="${lib.makeBinPath [ pkgs.bun ]}:$PATH"
            pluginsDir=${lib.escapeShellArg claude.pluginsDir}
            installer="$pluginsDir/obsidian/scripts/agy-install.ts"
            if [ ! -f "$installer" ]; then
              echo "agy: no obsidian agy-install at $installer — update $pluginsDir/obsidian and re-run" >&2
            elif [[ -v DRY_RUN ]]; then
              echo "agy: dry-run — would install obsidian plugin from $installer"
            else
              # From /, because bun runs what a bunfig.toml in its directory names.
              (cd / && bun "$installer" --global </dev/null) \
                || echo "agy: WARNING — obsidian plugin install failed; update $pluginsDir/obsidian and re-run" >&2
            fi
          )
        '' else ''
          (
            export PATH="${lib.makeBinPath [ pkgs.coreutils pkgs.jq ]}:$PATH"
            if [ -z "''${HOME:-}" ] || [ ! -d "$HOME" ]; then
              exit 0
            fi
            target="$HOME/.gemini/config/plugins/obsidian"
            # Steady state when obsidian is not installed: stay silent.
            if [ ! -e "$target" ] && [ ! -L "$target" ]; then
              exit 0
            fi
            # Only prune a real directory generated by obsidian itself, never a symlink or foreign plugin.
            cur="$HOME"
            for seg in .gemini config plugins obsidian; do
              cur="$cur/$seg"
              if [ -L "$cur" ] || [ ! -d "$cur" ]; then
                echo "agy: WARNING — leaving $target untouched ($cur is a symlink or not a directory)" >&2
                exit 0
              fi
            done
            marker="$target/.obsidian-generated"
            if [ -L "$marker" ] || [ ! -f "$marker" ]; then
              echo "agy: WARNING — leaving $target untouched (missing regular .obsidian-generated marker)" >&2
              exit 0
            fi
            if ! jq_err=$(jq -e '.generator == "obsidian"' "$marker" 2>&1 >/dev/null); then
              if [ -n "$jq_err" ]; then
                echo "agy: WARNING — leaving $target untouched (cannot verify marker: $jq_err)" >&2
              else
                echo "agy: WARNING — leaving $target untouched (marker is not generated by obsidian)" >&2
              fi
              exit 0
            fi
            if [[ -v DRY_RUN ]]; then
              echo "agy: dry-run — would prune obsidian plugin at $target"
            elif rm -rf "$target"; then
              echo "agy: pruned obsidian plugin (not in dotfiles.claude.plugins)"
            else
              echo "agy: WARNING — failed to prune obsidian plugin at $target" >&2
            fi
          )
        ''
      );
    };
}
