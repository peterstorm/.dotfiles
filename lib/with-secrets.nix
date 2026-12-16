# `with-secrets <set>... -- <command> [args...]`: sources the env files of the
# named sets into ONE process and execs it, so secrets never sit in an
# interactive shell's environment (where every child, coding agents included,
# would inherit them).
#
# `sets` maps a set name to an env file of `export NAME='value'` lines, e.g.
# { db = config.sops.templates."db-env".path; }. A real executable, not a shell
# function, so it behaves the same from a terminal, an agent's Bash tool or a
# Loom check. An unknown set, a missing `--`, no set or no command is refused
# with exit 2 and never defaulted. Tested by tests/with-secrets.nix.
{ pkgs, lib }:
sets:
let
  names = lib.concatStringsSep ", " (lib.attrNames sets);
in
pkgs.writeShellApplication {
  name = "with-secrets";
  text = ''
    usage() {
      echo "usage: with-secrets <set>... -- <command> [args...]   (sets: ${names})" >&2
      exit 2
    }
    selected=()
    while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
      selected+=("$1")
      shift
    done
    [ "''${1:-}" = "--" ] || usage
    shift
    [ "''${#selected[@]}" -gt 0 ] && [ "$#" -gt 0 ] || usage
    for set in "''${selected[@]}"; do
      case "$set" in
      ${lib.concatStrings (lib.mapAttrsToList (set: file: ''
        ${lib.escapeShellArg set}) env_file=${lib.escapeShellArg (toString file)} ;;
      '') sets)}
        *) echo "with-secrets: unknown set '$set' (known: ${names})" >&2; exit 2 ;;
      esac
      # shellcheck source=/dev/null
      source "$env_file"
    done
    exec "$@"
  '';
}
