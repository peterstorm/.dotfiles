# shellcheck shell=bash
# Sourced by interactive bash and zsh. agy runs hooks only from plugins that are
# already installed, so cortex (memory) is installed into the repository, or
# brought up to date there, before agy starts. The plugin ignores itself in git.
#
# Loom and scripts start the agy program itself and never come through here.
# `command agy` starts it without cortex being installed.
agy() {
  local root
  if root=$(git rev-parse --show-toplevel 2>/dev/null); then
    # From /, because bun runs what a bunfig.toml in its directory names, and the repository may be a stranger's.
    # Without input, which is agy's.
    (cd / && bun "$HOME/dev/claude-plugins/cortex/engine/src/cli.ts" agy-install --workspace="$root" </dev/null >/dev/null) ||
      echo "agy: cortex was not installed or updated here; starting anyway" >&2
  fi
  command agy "$@"
}
