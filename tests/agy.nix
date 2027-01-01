# Check for roles/home-manager/core-apps/agy: what the role gives each shell and activation, run
# with a fake agy and bun in the build sandbox. Build: nix build .#checks.<system>.agy
{ pkgs }:
let
  inherit (pkgs) lib;

  # A program that logs where it runs, its input and its arguments, one to a line. All log into the
  # one file, so that their order shows too. `exitVar` names the variable that holds its exit code.
  fake = name: exitVar: pkgs.writeShellScriptBin name ''
    { echo "${name} in $PWD, given <$(${pkgs.coreutils}/bin/cat)>"; printf ' <%s>\n' "$@"; } >> "$LOG"
    [ -z "''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" ] || echo " file login: $AGY_CLI_FORCE_FILE_TOKEN_STORAGE" >> "$LOG"
    echo "${name} speaks"
    exit "''${${exitVar}:-0}"
  '';

  fakeBun = fake "bun" "BUN_EXIT";
  hmLib = lib // {
    hm.dag.entryAfter = after: data: { inherit after data; };
  };

  obsidianFixtures = pkgs.runCommand "obsidian-agy-fixtures" { } ''
    mkdir -p "$out/with space/obsidian/scripts" "$out/stale/obsidian"
    : > "$out/with space/obsidian/scripts/agy-install.ts"
  '';

  role = plugins: pluginsDir: import ../roles/home-manager/core-apps/agy {
    pkgs = pkgs // { bun = fakeBun; };
    lib = hmLib;
    config.dotfiles.claude = { inherit plugins pluginsDir; };
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.antigravity-cli = fake "agy" "AGY_EXIT";
  };
  holds = plugins: lib.all (a: a.assertion) (role plugins "/the plugins").assertions;
  given = role [ "loom" "cortex" ] "/the plugins";
  withObsidian = role [ "loom" "cortex" "obsidian" ] "${obsidianFixtures}/with space";
  withStaleObsidian = role [ "loom" "cortex" "obsidian" ] "${obsidianFixtures}/stale";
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
  BASH_BIN="$(command -v bash)"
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

  # Activation helper: runs under `bash -euo pipefail` (matching Home Manager's activation shell)
  # with ambient PATH stripped to `/nonexistent` so each script must export every binary it runs.
  run_act() {
    local script="$1"; shift
    : > "$LOG"; rc=0
    PATH=/nonexistent "$BASH_BIN" -euo pipefail "$script" "$@" > out 2> err || rc=$?
  }

  # Activation: obsidian enabled with installer present (including a space in pluginsDir) runs bun
  # from / with --global and closed stdin using only its own exported PATH.
  run_act obsidian-install.sh <<< 'ignored'
  [ "$rc" = 0 ] && [ ! -s err ] || fail "obsidian install activation: exit $rc, err: $(cat err)"
  logged "bun in /, given <>" " <${obsidianFixtures}/with space/obsidian/scripts/agy-install.ts>" " <--global>" \
    || fail "obsidian install activation log mismatch"

  # Activation: both DRY_RUN=1 and empty DRY_RUN="" (including unexported) skip running bun.
  DRY_RUN=1 run_act obsidian-install.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "obsidian install DRY_RUN=1: exit $rc, log: $(cat "$LOG"), err: $(cat err)"
  grep -q "dry-run" out || fail "obsidian install DRY_RUN=1 did not report dry-run: $(cat out)"

  DRY_RUN="" run_act obsidian-install.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "obsidian install DRY_RUN empty: exit $rc, log: $(cat "$LOG"), err: $(cat err)"
  grep -q "dry-run" out || fail "obsidian install DRY_RUN empty did not report dry-run: $(cat out)"

  # Activation: installer failure warns and does not abort activation.
  BUN_EXIT=1 run_act obsidian-install.sh
  [ "$rc" = 0 ] || fail "obsidian failed install aborted activation ($rc)"
  grep -q "obsidian plugin install failed" err || fail "obsidian failed install went unsaid: $(cat err)"

  # Activation: stale checkout without agy-install.ts warns cleanly without calling bun.
  run_act obsidian-stale.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] || fail "obsidian stale checkout: exit $rc, log: $(cat "$LOG")"
  grep -q "no obsidian agy-install" err || fail "obsidian stale checkout went unsaid: $(cat err)"

  # Activation: sourcing inside a parent shell does not leak PATH or local variables, and still
  # honors an unexported DRY_RUN variable from Home Manager's activation shell.
  for script in obsidian-install.sh obsidian-prune.sh; do
    "$BASH_BIN" -euo pipefail -c '
      orig_path="$PATH"
      DRY_RUN=""
      source "$1" >/dev/null
      [ "$PATH" = "$orig_path" ]
      [ ! -v pluginsDir ] && [ ! -v installer ] && [ ! -v target ] && [ ! -v marker ]
    ' _ "$script" || fail "subshell isolation failed for $script"
  done

  # Activation: prune handles unset, empty, and missing HOME silently.
  : > "$LOG"; rc=0
  env -u HOME PATH=/nonexistent "$BASH_BIN" -euo pipefail obsidian-prune.sh > out 2> err || rc=$?
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune unset HOME: exit $rc, $(cat out err)"

  HOME="" run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune empty HOME: exit $rc, $(cat out err)"

  HOME="$root/no-such-home" run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune missing HOME: exit $rc, $(cat out err)"

  # Activation: obsidian disabled when ~/.gemini is absent (steady-state hansen142) is silent.
  rm -rf "$HOME/.gemini"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune absent ~/.gemini: exit $rc, $(cat out err)"

  # Activation: DRY_RUN=1 and DRY_RUN="" leave a genuine generated directory untouched.
  target="$HOME/.gemini/config/plugins/obsidian"
  mkdir -p "$target/skills/add-note" "$HOME/.gemini/config/plugins/other" "$HOME/.gemini/antigravity-cli"
  printf '{"generator":"obsidian"}\n' > "$target/.obsidian-generated"
  printf '{"name":"obsidian"}\n' > "$target/plugin.json"
  printf '# add-note\n' > "$target/skills/add-note/SKILL.md"
  printf '{"name":"other"}\n' > "$HOME/.gemini/config/plugins/other/plugin.json"
  printf 'keep\n' > "$HOME/.gemini/antigravity-cli/keep"

  for dry in "1" ""; do
    DRY_RUN="$dry" run_act obsidian-prune.sh
    [ "$rc" = 0 ] && [ -d "$target" ] && [ ! -s err ] || fail "prune DRY_RUN='$dry': exit $rc, err: $(cat err)"
    grep -q "dry-run" out || fail "prune DRY_RUN='$dry' missing dry-run output: $(cat out)"
  done

  # Activation: prune failure (unwritable parent/target dir) warns on stderr without aborting activation.
  chmod 555 "$target" "$HOME/.gemini/config/plugins"
  run_act obsidian-prune.sh
  chmod 755 "$HOME/.gemini/config/plugins" "$target"
  [ "$rc" = 0 ] && [ -d "$target" ] && [ -f "$target/.obsidian-generated" ] && [ ! -s out ] \
    || fail "prune failure: exit $rc, out: $(cat out)"
  grep -q "failed to prune obsidian plugin" err || fail "prune failure went unsaid: $(cat err)"

  # Activation: genuine generated plugin (with nested files) is pruned while siblings survive.
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -e "$target" ] && [ ! -s err ] || fail "genuine prune: exit $rc, err: $(cat err)"
  [ -f "$HOME/.gemini/config/plugins/other/plugin.json" ] && [ -f "$HOME/.gemini/antigravity-cli/keep" ] \
    || fail "genuine prune damaged sibling plugin or state"
  [ "$(cat out)" = "agy: pruned obsidian plugin (not in dotfiles.claude.plugins)" ] \
    || fail "genuine prune unexpected stdout: $(cat out)"

  # Activation: foreign directories, malformed/non-object/wrong markers, and symlinked markers
  # are left untouched with a warning on stderr and empty stdout.
  mkdir -p "$target"
  printf 'mine\n' > "$target/plugin.json"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ -f "$target/plugin.json" ] && [ ! -s out ] && grep -q "leaving .* untouched" err \
    || fail "prune foreign dir without marker: exit $rc, out=$(cat out), err=$(cat err)"

  printf '{not valid json\n' > "$target/.obsidian-generated"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ -f "$target/plugin.json" ] && [ ! -s out ] && grep -q "cannot verify marker" err \
    || fail "prune malformed marker: exit $rc, out=$(cat out), err=$(cat err)"

  printf '123\n' > "$target/.obsidian-generated"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ -f "$target/plugin.json" ] && [ ! -s out ] && grep -q "cannot verify marker" err \
    || fail "prune non-object marker: exit $rc, out=$(cat out), err=$(cat err)"

  printf '{"generator":"other"}\n' > "$target/.obsidian-generated"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ -f "$target/plugin.json" ] && [ ! -s out ] && grep -q "not generated by obsidian" err \
    || fail "prune foreign generator: exit $rc, out=$(cat out), err=$(cat err)"

  printf '{"generator":"obsidian"}\n' > "$root/real-marker.json"
  rm "$target/.obsidian-generated"
  ln -s "$root/real-marker.json" "$target/.obsidian-generated"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ -f "$target/plugin.json" ] && [ -L "$target/.obsidian-generated" ] && [ ! -s out ] && grep -q "leaving .* untouched" err \
    || fail "prune symlinked marker: exit $rc, out=$(cat out), err=$(cat err)"

  # Activation: symlinked target and every symlinked ancestor (.gemini, config, plugins) are
  # refused without traversing, preserving both the symlink and the real target behind it.
  check_symlink_refused() {
    local name="$1" link="$2" sub="$3" real="$root/real-$1"
    rm -rf "$HOME/.gemini"
    mkdir -p "$(dirname "$link")" "$real$sub"
    printf '{"generator":"obsidian"}\n' > "$real$sub/.obsidian-generated"
    ln -s "$real" "$link"
    run_act obsidian-prune.sh
    [ "$rc" = 0 ] && [ -L "$link" ] && [ -f "$real$sub/.obsidian-generated" ] && [ ! -s out ] && grep -q "leaving .* untouched" err \
      || fail "obsidian prune traversed symlinked $name: exit $rc, out=$(cat out), err=$(cat err)"
  }
  check_symlink_refused target  "$HOME/.gemini/config/plugins/obsidian" ""
  check_symlink_refused plugins "$HOME/.gemini/config/plugins"          "/obsidian"
  check_symlink_refused config  "$HOME/.gemini/config"                  "/plugins/obsidian"
  check_symlink_refused gemini  "$HOME/.gemini"                         "/config/plugins/obsidian"

  touch "$out"
''
