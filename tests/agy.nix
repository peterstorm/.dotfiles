# Check for roles/home-manager/core-apps/agy/agy.sh in both shells that source it, with a fake agy
# and bun in the build sandbox. Build: nix build .#checks.<system>.agy
{ pkgs }:
let
  # Each fake logs its arguments, one to a line, into the one log, so that their order shows too.
  agy = pkgs.writeShellScriptBin "agy" ''
    { echo "agy in $PWD, given <$(cat)>"; printf ' <%s>\n' "$@"; } >> "$LOG"
    exit "''${AGY_EXIT:-0}"
  '';
  bun = pkgs.writeShellScriptBin "bun" ''
    { echo "bun in $PWD, given <$(cat)>"; printf ' <%s>\n' "$@"; } >> "$LOG"
    echo "chatter"
    exit "''${BUN_EXIT:-0}"
  '';
  agySh = ../roles/home-manager/core-apps/agy/agy.sh;
in
pkgs.runCommand "agy-check" { nativeBuildInputs = [ agy bun pkgs.git pkgs.zsh pkgs.shellcheck ]; } ''
  fail() { echo "FAIL: $*" >&2; exit 1; }
  shellcheck ${agySh}

  export HOME="$PWD/home" LOG="$PWD/log"
  mkdir -p "$HOME" plain "repo with space/sub"
  git init -q "repo with space"
  root="$PWD"
  installer=" <$HOME/dev/claude-plugins/cortex/engine/src/cli.ts>"

  # run <shell> <directory> <agy arguments...>: what a prompt in that directory would do.
  run() {
    local shell="$1" dir="$2"; shift 2
    : > "$LOG"; rc=0
    (cd "$dir" && printf 'the prompt' | "$shell" -c 'source "$0"; agy "$@"' ${agySh} "$@") > out 2> err || rc=$?
  }

  for shell in bash zsh; do
    # In a repository: cortex goes into its root first, then agy starts where it was called, with its
    # arguments and its input whole. bun runs in /, where no repository's bunfig.toml is loaded.
    run $shell "repo with space/sub" -p "two words" ""
    printf '%s\n' "bun in /, given <>" "$installer" " <agy-install>" " <--workspace=$root/repo with space>" \
      "agy in $root/repo with space/sub, given <the prompt>" " <-p>" " <two words>" " <>" > want
    diff want "$LOG" || fail "$shell: in a repository"
    [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "$shell: said something, or exit $rc: $(cat out err)"

    # Outside one there is nothing to install into.
    run $shell plain models
    printf '%s\n' "agy in $root/plain, given <the prompt>" " <models>" > want
    diff want "$LOG" || fail "$shell: outside a repository"

    # A failed install is said, and never keeps agy from starting. agy's own exit code is the result.
    BUN_EXIT=1 AGY_EXIT=7 run $shell "repo with space" -c
    grep -q "^agy in" "$LOG" || fail "$shell: agy did not start after a failed install"
    grep -q "cortex was not installed" err || fail "$shell: a failed install went unsaid"
    [ "$rc" = 7 ] || fail "$shell: exit $rc, want agy's 7"
  done
  touch "$out"
''
