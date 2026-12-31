# Check for roles/home-manager/core-apps/agy: what the role gives each shell, run in that shell, with
# a fake agy and bun in the build sandbox. Build: nix build .#checks.<system>.agy
{ pkgs }:
let
  inherit (pkgs) lib;

  # A program that logs where it runs, its input and its arguments, one to a line. All log into the
  # one file, so that their order shows too. `exitVar` names the variable that holds its exit code.
  fake = name: exitVar: pkgs.writeShellScriptBin name ''
    { echo "${name} in $PWD, given <$(cat)>"; printf ' <%s>\n' "$@"; } >> "$LOG"
    [ -z "''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" ] || echo " file login: $AGY_CLI_FORCE_FILE_TOKEN_STORAGE" >> "$LOG"
    echo "${name} speaks"
    exit "''${${exitVar}:-0}"
  '';

  role = plugins: import ../roles/home-manager/core-apps/agy {
    inherit pkgs lib;
    config.dotfiles.claude = { inherit plugins; pluginsDir = "/the plugins"; };
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli = fake "agy" "AGY_EXIT";
  };
  holds = plugins: lib.all (a: a.assertion) (role plugins).assertions;
  given = role [ "loom" "cortex" ];
in
assert lib.assertMsg (holds [ "loom" "cortex" ]) "the role refuses a machine that has cortex";
assert lib.assertMsg (!holds [ "loom" ]) "the role accepts a machine that has no cortex";
pkgs.runCommand "agy-check"
{
  # agy comes from the role's own packages.
  nativeBuildInputs = given.home.packages ++ [ (fake "bun" "BUN_EXIT") pkgs.git pkgs.zsh pkgs.shellcheck ];
  bashInit = given.programs.bash.initExtra;
  zshInit = given.programs.zsh.initContent;
  passAsFile = [ "bashInit" "zshInit" ];
} ''
  fail() { echo "FAIL: $*" >&2; exit 1; }
  cp "$bashInitPath" bash.init; cp "$zshInitPath" zsh.init
  shellcheck bash.init zsh.init

  export HOME="$PWD/home" LOG="$PWD/log"
  root="$PWD"
  mkdir -p "$HOME" plain "repo with space/sub" broken
  git init -q "repo with space"
  git init -q broken; echo "[core" > broken/.git/config

  # run <shell> <directory> <agy arguments...>: what a prompt in that directory would do.
  run() {
    local shell="$1" dir="$2"; shift 2
    : > "$LOG"; rc=0
    (cd "$dir" && printf 'the prompt' | "$shell" -c 'source "$0"; agy "$@"' "$root/$shell.init" "$@") > out 2> err || rc=$?
  }
  logged() { printf '%s\n' "$@" > want; diff want "$LOG"; }

  for shell in bash zsh; do
    # In a repository: cortex goes into its root first, then agy starts where it was called, with its
    # arguments and its input whole. bun runs in /, where no repository's bunfig.toml is loaded.
    run $shell "repo with space/sub" -p "two words" ""
    logged "bun in /, given <>" " </the plugins/cortex/engine/src/cli.ts>" " <agy-install>" " <--workspace=$root/repo with space>" \
      "agy in $root/repo with space/sub, given <the prompt>" " <-p>" " <two words>" " <>" || fail "$shell: in a repository"
    [ "$rc" = 0 ] && [ "$(cat out)" = "agy speaks" ] && [ ! -s err ] || fail "$shell: exit $rc, said: $(cat out err)"

    # Outside one there is nothing to install into, and nothing to say.
    run $shell plain models
    logged "agy in $root/plain, given <the prompt>" " <models>" || fail "$shell: outside a repository"
    [ ! -s err ] || fail "$shell: outside a repository, said: $(cat err)"

    # A repository git cannot read is said, with git's reason, and agy starts.
    run $shell broken models
    logged "agy in $root/broken, given <the prompt>" " <models>" || fail "$shell: in a broken repository"
    grep -q "cortex was not installed.*bad config" err || fail "$shell: a broken repository went unsaid: $(cat err)"

    # A failed install is said, with what to update, and agy starts. Its exit code is the result.
    BUN_EXIT=1 AGY_EXIT=7 run $shell "repo with space" -c
    grep -q "^agy in" "$LOG" || fail "$shell: agy did not start after a failed install"
    grep -q "is /the plugins/cortex up to date" err || fail "$shell: a failed install went unsaid: $(cat err)"
    [ "$rc" = 7 ] || fail "$shell: exit $rc, want agy's 7"

    # A login in the file is used, by agy alone and also without the function. An empty file is no login.
    login="$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"
    mkdir -p "$(dirname "$login")"; : > "$login"
    run $shell plain models
    logged "agy in $root/plain, given <the prompt>" " <models>" || fail "$shell: with an empty login file"
    echo token > "$login"
    AGY_EXIT=7 run $shell "repo with space" -p "two words" ""
    logged "bun in /, given <>" " </the plugins/cortex/engine/src/cli.ts>" " <agy-install>" " <--workspace=$root/repo with space>" \
      "agy in $root/repo with space, given <the prompt>" " <-p>" " <two words>" " <>" " file login: true" || fail "$shell: with a login file"
    [ "$rc" = 7 ] || fail "$shell: with a login file: exit $rc, want agy's 7"
    : > "$LOG"; (cd plain && agy models < /dev/null > /dev/null)
    logged "agy in $root/plain, given <>" " <models>" " file login: true" || fail "the program itself, with a login file"
    [ -z "''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" ] || fail "the setting leaked"
    rm "$login"
  done
  touch "$out"
''
