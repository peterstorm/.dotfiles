# shellcheck shell=bash
# Sourced by interactive bash and zsh. agy runs hooks only from plugins that are
# already installed, so cortex (memory) is installed into the repository, or
# brought up to date there, before agy starts. The plugin ignores itself in git.
#
# It also makes agy find a login that is in a file.
#
# Loom and scripts start the agy program itself and never come through here.
# `command agy` starts it without either.
#
# default.nix puts cortex's checkout in the place of @cortex@.
agy() {
  local root why
  if root=$(git rev-parse --show-toplevel 2>/dev/null); then
    # From /, because bun runs what a bunfig.toml in its directory names, and the repository may be a stranger's.
    # Without input, which is agy's.
    (cd / && bun @cortex@/engine/src/cli.ts agy-install --workspace="$root" </dev/null >/dev/null) ||
      echo "agy: cortex was not installed or updated here; is" @cortex@ "up to date? Starting anyway." >&2
  else
    why=$(LC_ALL=C git rev-parse --show-toplevel 2>&1)
    case "$why" in
      *"not a git repository"*) ;; # nothing to install into
      *) echo "agy: cortex was not installed or updated here: $why" >&2 ;;
    esac
  fi
  # Outside SSH, agy looks for its login in the desktop keyring alone. A login over SSH is in this file, and
  # without a keyring agy would ask for it again. Where the login is in the keyring, there is no file.
  if [ -s "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified" ]; then
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true command agy "$@"
  else
    command agy "$@"
  fi
}
