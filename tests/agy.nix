# Check for roles/home-manager/core-apps/agy: what the role gives each shell and activation, run
# with a fake agy and bun in the build sandbox. Build: nix build .#checks.<system>.agy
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

  fakeBun = fake "bun" "BUN_EXIT";
  hmLib = lib // {
    hm.dag.entryAfter = after: data: { inherit after data; };
  };

  obsidianCheckout = pkgs.runCommand "obsidian-plugins" { } ''
    mkdir -p "$out/with space/obsidian/scripts"
    : > "$out/with space/obsidian/scripts/agy-install.ts"
  '';
  staleCheckout = pkgs.runCommand "stale-obsidian-plugins" { } ''
    mkdir -p "$out/obsidian"
  '';

  role = plugins: pluginsDir: import ../roles/home-manager/core-apps/agy {
    pkgs = pkgs // { bun = fakeBun; };
    lib = hmLib;
    config.dotfiles.claude = { inherit plugins pluginsDir; };
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli = fake "agy" "AGY_EXIT";
  };
  holds = plugins: lib.all (a: a.assertion) (role plugins "/the plugins").assertions;
  given = role [ "loom" "cortex" ] "/the plugins";
  withObsidian = role [ "loom" "cortex" "obsidian" ] "${obsidianCheckout}/with space";
  withStaleObsidian = role [ "loom" "cortex" "obsidian" ] "${staleCheckout}";
in
assert lib.assertMsg (holds [ "loom" "cortex" ]) "the role refuses a machine that has cortex";
assert lib.assertMsg (!holds [ "loom" ]) "the role accepts a machine that has no cortex";
assert lib.assertMsg (withObsidian.home.activation.agyObsidian.after == [ "writeBoundary" "claudePluginsWorkspace" ])
  "agyObsidian activation must run after writeBoundary and claudePluginsWorkspace";
assert lib.assertMsg (given.home.activation.agyObsidian.after == [ "writeBoundary" "claudePluginsWorkspace" ])
  "agyObsidian prune activation must run after writeBoundary and claudePluginsWorkspace";
pkgs.runCommand "agy-check"
{
  # agy comes from the role's own packages.
  nativeBuildInputs = given.home.packages ++ [ fakeBun pkgs.git pkgs.zsh pkgs.shellcheck ];
  bashInit = given.programs.bash.initExtra;
  zshInit = given.programs.zsh.initContent;
  obsidianInstallAct = withObsidian.home.activation.agyObsidian.data;
  obsidianStaleAct = withStaleObsidian.home.activation.agyObsidian.data;
  obsidianPruneAct = given.home.activation.agyObsidian.data;
  passAsFile = [ "bashInit" "zshInit" "obsidianInstallAct" "obsidianStaleAct" "obsidianPruneAct" ];
} ''
  fail() { echo "FAIL: $*" >&2; exit 1; }
  cp "$bashInitPath" bash.init; cp "$zshInitPath" zsh.init
  cp "$obsidianInstallActPath" obsidian-install.sh
  cp "$obsidianStaleActPath" obsidian-stale.sh
  cp "$obsidianPruneActPath" obsidian-prune.sh
  shellcheck bash.init zsh.init
  shellcheck -s bash obsidian-install.sh obsidian-stale.sh obsidian-prune.sh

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

  # Activation tests run under `bash -euo pipefail`, matching Home Manager's strict activation shell.

  # Activation: obsidian enabled with installer present (including a space in pluginsDir) runs bun
  # from / with --global and closed stdin.
  : > "$LOG"; rc=0
  (printf 'ignored' | bash -euo pipefail obsidian-install.sh) > out 2> err || rc=$?
  [ "$rc" = 0 ] && [ ! -s err ] || fail "obsidian install activation: exit $rc, err: $(cat err)"
  logged "bun in /, given <>" " <${obsidianCheckout}/with space/obsidian/scripts/agy-install.ts>" " <--global>" \
    || fail "obsidian install activation log mismatch"

  # Activation: DRY_RUN=1 skips running bun.
  : > "$LOG"; rc=0
  (DRY_RUN=1 bash -euo pipefail obsidian-install.sh) > out 2> err || rc=$?
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "obsidian install dry-run: exit $rc, log: $(cat "$LOG"), err: $(cat err)"
  grep -q "dry-run" out || fail "obsidian install dry-run did not report dry-run: $(cat out)"

  # Activation: installer failure warns and does not abort activation.
  : > "$LOG"; rc=0
  (BUN_EXIT=1 bash -euo pipefail obsidian-install.sh) > out 2> err || rc=$?
  [ "$rc" = 0 ] || fail "obsidian failed install aborted activation ($rc)"
  grep -q "obsidian plugin install failed" err || fail "obsidian failed install went unsaid: $(cat err)"

  # Activation: stale checkout without agy-install.ts warns cleanly without calling bun.
  : > "$LOG"; rc=0
  bash -euo pipefail obsidian-stale.sh > out 2> err || rc=$?
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] || fail "obsidian stale checkout: exit $rc, log: $(cat "$LOG")"
  grep -q "no obsidian agy-install" err || fail "obsidian stale checkout went unsaid: $(cat err)"

  # Activation: obsidian disabled when ~/.gemini is absent (steady-state hansen142) is silent and exits 0.
  rm -rf "$HOME/.gemini"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ ! -s out ] && [ ! -s err ] || fail "obsidian prune absent ~/.gemini produced output: $(cat out err)"

  # Activation: obsidian disabled with DRY_RUN=1 leaves a generated directory in place.
  target="$HOME/.gemini/config/plugins/obsidian"
  mkdir -p "$target"
  printf '{"generator":"obsidian"}\n' > "$target/.obsidian-generated"
  DRY_RUN=1 bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -d "$target" ] && [ ! -s err ] || fail "obsidian prune dry-run removed dir or errored: $(cat err)"
  grep -q "dry-run" out || fail "obsidian prune dry-run did not report dry-run: $(cat out)"

  # Activation: obsidian disabled prunes a genuine generated directory.
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ ! -e "$target" ] || fail "obsidian prune did not remove generated dir"
  grep -q "pruned obsidian plugin" out || fail "obsidian prune did not log removal: $(cat out)"

  # Activation: obsidian disabled leaves foreign directories, malformed/wrong markers, and symlinks alone.
  mkdir -p "$target"
  printf 'mine\n' > "$target/plugin.json"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$target/plugin.json" ] || fail "obsidian prune removed foreign dir without marker"

  printf '{not valid json\n' > "$target/.obsidian-generated"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$target/plugin.json" ] || fail "obsidian prune removed dir with malformed marker"

  printf '{"generator":"other"}\n' > "$target/.obsidian-generated"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$target/plugin.json" ] || fail "obsidian prune removed dir with foreign generator"

  # Symlinked marker is refused.
  printf '{"generator":"obsidian"}\n' > "$root/real-marker.json"
  rm "$target/.obsidian-generated"
  ln -s "$root/real-marker.json" "$target/.obsidian-generated"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$target/plugin.json" ] || fail "obsidian prune followed symlinked marker"

  # Symlinked target dir is refused.
  rm -rf "$target"
  mkdir -p "$root/elsewhere"
  printf '{"generator":"obsidian"}\n' > "$root/elsewhere/.obsidian-generated"
  ln -s "$root/elsewhere" "$target"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -L "$target" ] && [ -f "$root/elsewhere/.obsidian-generated" ] || fail "obsidian prune followed symlinked target"

  # Symlinked ~/.gemini/config/plugins ancestor is refused.
  rm -rf "$HOME/.gemini/config/plugins"
  mkdir -p "$root/real-plugins/obsidian"
  printf '{"generator":"obsidian"}\n' > "$root/real-plugins/obsidian/.obsidian-generated"
  ln -s "$root/real-plugins" "$HOME/.gemini/config/plugins"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$root/real-plugins/obsidian/.obsidian-generated" ] || fail "obsidian prune traversed symlinked plugins ancestor"

  # Symlinked ~/.gemini/config ancestor is refused.
  rm -rf "$HOME/.gemini/config"
  mkdir -p "$root/real-config/plugins/obsidian"
  printf '{"generator":"obsidian"}\n' > "$root/real-config/plugins/obsidian/.obsidian-generated"
  ln -s "$root/real-config" "$HOME/.gemini/config"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$root/real-config/plugins/obsidian/.obsidian-generated" ] || fail "obsidian prune traversed symlinked config ancestor"

  # Symlinked ~/.gemini ancestor is refused.
  rm -rf "$HOME/.gemini"
  mkdir -p "$root/real-gemini/config/plugins/obsidian"
  printf '{"generator":"obsidian"}\n' > "$root/real-gemini/config/plugins/obsidian/.obsidian-generated"
  ln -s "$root/real-gemini" "$HOME/.gemini"
  bash -euo pipefail obsidian-prune.sh > out 2> err
  [ -f "$root/real-gemini/config/plugins/obsidian/.obsidian-generated" ] || fail "obsidian prune traversed symlinked .gemini ancestor"

  touch "$out"
''
