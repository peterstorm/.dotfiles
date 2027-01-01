# Check for roles/home-manager/core-apps/agy: the file-token agy wrapper, the
# Home Manager global plugin activations (cortex, loom, obsidian install/prune),
# and shell aliases, run hermetically with a fake agy and bun in the build sandbox.
# Build: nix build .#checks.<system>.agy
{ pkgs }:
let
  inherit (pkgs) lib;
  hmLib = lib // {
    hm.dag.entryAfter = after: data: { inherit after data; };
  };

  # A program that logs where it runs, its input, relevant env vars, and its
  # arguments, one to a line. `exitVar` names the variable that holds its exit code.
  fake = name: exitVar: pkgs.writeShellScriptBin name ''
    { echo "${name} in $PWD, given <$(${pkgs.coreutils}/bin/cat)>"; printf ' <%s>\n' "$@"; } >> "$LOG"
    [ -z "''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" ] || echo " file login: $AGY_CLI_FORCE_FILE_TOKEN_STORAGE" >> "$LOG"
    [ -z "''${LOOM_SESSION_DIRECTORY:-}" ] || echo " loom-session-dir: $LOOM_SESSION_DIRECTORY" >> "$LOG"
    [ -z "''${LOOM_STATE_PATH:-}" ] || echo " loom-state-path: $LOOM_STATE_PATH" >> "$LOG"
    echo "${name} speaks"
    exit "''${${exitVar}:-0}"
  '';

  # Failing decoy placed in ambient PATH to prove activation's prepended pkgs.bun wins.
  decoyBun = pkgs.writeShellScriptBin "bun" ''
    echo "DECOY bun on ambient PATH must never be selected" >&2
    exit 99
  '';

  fakeBun = fake "bun" "BUN_EXIT";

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

  given = role [ "loom" "cortex" ] "@PLUGINS DIR@";
  cortexOnly = role [ "cortex" ] "@PLUGINS DIR@";
  loomOnly = role [ "loom" ] "@PLUGINS DIR@";
  obsidianOnly = role [ "obsidian" ] "${obsidianFixtures}/with space";
  withObsidian = role [ "loom" "cortex" "obsidian" ] "${obsidianFixtures}/with space";
  withStaleObsidian = role [ "loom" "cortex" "obsidian" ] "${obsidianFixtures}/stale";

  activation = given.home.activation.installAgyPlugins;
  cortexOnlyActivation = cortexOnly.home.activation.installAgyPlugins;
  loomOnlyActivation = loomOnly.home.activation.installAgyPlugins;
in
assert lib.assertMsg (holds [ "loom" "cortex" ]) "the role refuses a machine that has loom and cortex";
assert lib.assertMsg (holds [ "cortex" ]) "the role refuses a machine that has cortex alone";
assert lib.assertMsg (holds [ "loom" ]) "the role refuses a machine that has loom alone";
assert lib.assertMsg (holds [ "obsidian" ]) "the role refuses a machine that has obsidian alone";
assert lib.assertMsg (!holds [ ]) "the role accepts a machine that has no agy plugins";
assert lib.assertMsg (!(given.programs.bash ? initExtra)) "retired agy() bash function must not be defined";
assert lib.assertMsg (!(given.programs.zsh ? initContent)) "retired agy() zsh function must not be defined";
assert lib.assertMsg (given.programs.bash.shellAliases ? loom-agy-sync) "bash must define loom-agy-sync when loom is enabled";
assert lib.assertMsg (given.programs.zsh.shellAliases ? loom-agy-sync) "zsh must define loom-agy-sync when loom is enabled";
assert lib.assertMsg (!(cortexOnly.programs.bash.shellAliases ? loom-agy-sync)) "bash must omit loom-agy-sync when loom is absent";
assert lib.assertMsg (!(cortexOnly.programs.zsh.shellAliases ? loom-agy-sync)) "zsh must omit loom-agy-sync when loom is absent";
assert lib.assertMsg (loomOnly.programs.bash.shellAliases ? loom-agy-sync) "bash must define loom-agy-sync when loom is enabled alone";
assert lib.assertMsg (loomOnly.programs.zsh.shellAliases ? loom-agy-sync) "zsh must define loom-agy-sync when loom is enabled alone";
assert lib.assertMsg (!(obsidianOnly.home.activation ? installAgyPlugins)) "installAgyPlugins must be omitted when neither cortex nor loom is enabled";
assert lib.assertMsg (activation.after == [ "writeBoundary" "claudePluginsWorkspace" ])
  "installAgyPlugins must run after writeBoundary and claudePluginsWorkspace";
assert lib.assertMsg (withObsidian.home.activation.agyObsidian.after == [ "writeBoundary" "claudePluginsWorkspace" ])
  "agyObsidian activation must run after writeBoundary and claudePluginsWorkspace";
assert lib.assertMsg (given.home.activation.agyObsidian.after == [ "writeBoundary" "claudePluginsWorkspace" ])
  "agyObsidian prune activation must run after writeBoundary and claudePluginsWorkspace";
pkgs.runCommand "agy-check"
{
  # Ambient PATH carries decoyBun, proving installAgyPlugins' prepended pkgs.bun takes precedence.
  nativeBuildInputs = [ decoyBun ] ++ given.home.packages ++ [ pkgs.zsh pkgs.shellcheck ];
  activationBoth = activation.data;
  activationCortexOnly = cortexOnlyActivation.data;
  activationLoomOnly = loomOnlyActivation.data;
  bashSyncAlias = given.programs.bash.shellAliases.loom-agy-sync;
  zshSyncAlias = given.programs.zsh.shellAliases.loom-agy-sync;
  obsidianInstallAct = withObsidian.home.activation.agyObsidian.data;
  obsidianStaleAct = withStaleObsidian.home.activation.agyObsidian.data;
  obsidianPruneAct = given.home.activation.agyObsidian.data;
  passAsFile = [
    "activationBoth"
    "activationCortexOnly"
    "activationLoomOnly"
    "bashSyncAlias"
    "zshSyncAlias"
    "obsidianInstallAct"
    "obsidianStaleAct"
    "obsidianPruneAct"
  ];
} ''
  fail() { echo "FAIL: $*" >&2; exit 1; }

  cp "$activationBothPath" act-both.sh
  cp "$activationCortexOnlyPath" act-cortex.sh
  cp "$activationLoomOnlyPath" act-loom.sh
  cp "$obsidianInstallActPath" obsidian-install.sh
  cp "$obsidianStaleActPath" obsidian-stale.sh
  cp "$obsidianPruneActPath" obsidian-prune.sh
  shellcheck -s bash act-both.sh act-cortex.sh act-loom.sh obsidian-install.sh obsidian-stale.sh obsidian-prune.sh

  export HOME="$PWD/home" LOG="$PWD/log"
  root="$PWD"
  BASH_BIN="$(command -v bash)"
  pluginsDir="$root/the plugins"
  mkdir -p "$HOME" work

  sed "s|@PLUGINS DIR@|$pluginsDir|g" act-both.sh > run-both.sh
  sed "s|@PLUGINS DIR@|$pluginsDir|g" act-cortex.sh > run-cortex.sh
  sed "s|@PLUGINS DIR@|$pluginsDir|g" act-loom.sh > run-loom.sh

  logged() { printf '%s\n' "$@" > want; diff -u want "$LOG"; }

  # Activation helper: runs under `bash -euo pipefail` (matching Home Manager's activation shell)
  # with ambient PATH stripped to `/nonexistent` so each script must export every binary it runs.
  run_act() {
    local script="$1"; shift
    : > "$LOG"; rc=0
    PATH=/nonexistent "$BASH_BIN" -euo pipefail "$script" "$@" > out 2> err || rc=$?
  }

  # 1. Missing checkouts: skips gracefully under strict HM flags, silent stdout, warnings on stderr.
  printf 'caller stdin' | PATH=/nonexistent "$BASH_BIN" -euo pipefail run-both.sh > out 2> err \
    || fail "activation failed with missing checkouts"
  [ ! -s "$LOG" ] || fail "bun should not run when checkouts are absent: $(cat "$LOG")"
  [ ! -s out ] || fail "unexpected stdout with missing checkouts: $(cat out)"
  grep -q "no cortex checkout" err || fail "missing cortex warning absent: $(cat err)"
  grep -q "no loom checkout" err || fail "missing loom warning absent: $(cat err)"

  # 2. Both checkouts present: prepended pkgs.bun wins over decoyBun on ambient PATH, runs from /
  #    with empty stdin, clears ambient LOOM_SESSION_DIRECTORY/LOOM_STATE_PATH for Loom, and stays
  #    silent on stdout. Also works with ambient PATH=/nonexistent.
  mkdir -p "$pluginsDir/cortex/engine/src" "$pluginsDir/loom/engine/src" "$pluginsDir/loom/scripts"
  : > "$pluginsDir/cortex/engine/src/cli.ts"
  : > "$pluginsDir/loom/engine/src/cli.ts"
  : > "$LOG"
  printf 'caller stdin' | LOOM_SESSION_DIRECTORY="/stale" LOOM_STATE_PATH="/stale/graph.json" \
    "$BASH_BIN" -euo pipefail run-both.sh > out 2> err || fail "activation failed with ambient decoyBun"
  [ ! -s out ] || fail "activation leaked stdout: $(cat out)"
  [ ! -s err ] || fail "unexpected stderr on happy activation: $(cat err)"
  logged \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/cortex/engine/src/cli.ts>" " <agy-install>" " <--global>" \
    " loom-session-dir: /stale" " loom-state-path: /stale/graph.json" \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/loom/engine/src/cli.ts>" " <helper>" " <agy-install>" " <--global>" \
    || fail "activation commands mismatch"

  : > "$LOG"
  printf 'caller stdin' | PATH=/nonexistent "$BASH_BIN" -euo pipefail run-both.sh > out 2> err \
    || fail "activation failed with PATH=/nonexistent"
  [ ! -s out ] && [ ! -s err ] || fail "activation with PATH=/nonexistent wrote out/err: $(cat out err)"

  # 3. Cortex-only configuration installs only cortex, never loom.
  run_act run-cortex.sh <<< 'caller stdin'
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "cortex-only activation: exit $rc, $(cat out err)"
  logged \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/cortex/engine/src/cli.ts>" " <agy-install>" " <--global>" \
    || fail "cortex-only activation commands mismatch"

  # 4. Loom-only configuration installs only loom, never cortex.
  run_act run-loom.sh <<< 'caller stdin'
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "loom-only activation: exit $rc, $(cat out err)"
  logged \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/loom/engine/src/cli.ts>" " <helper>" " <agy-install>" " <--global>" \
    || fail "loom-only activation commands mismatch"

  # 5. Both DRY_RUN=1 and empty DRY_RUN="" skip all bun invocations and report dry-run on stdout.
  for dry in "1" ""; do
    DRY_RUN="$dry" run_act run-both.sh <<< 'caller stdin'
    [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "installAgyPlugins DRY_RUN='$dry': exit $rc, log=$(cat "$LOG"), err=$(cat err)"
    grep -q "dry-run" out || fail "installAgyPlugins DRY_RUN='$dry' notice missing: $(cat out)"
  done

  # 6. Failing bun runs BOTH installers (Cortex failure does not abort Loom under set -e), warns on stderr, exits 0.
  BUN_EXIT=1 run_act run-both.sh <<< 'caller stdin'
  [ "$rc" = 0 ] && [ ! -s out ] || fail "activation should stay non-fatal on bun failure ($rc, out=$(cat out))"
  grep -q "cortex global plugin install failed" err || fail "missing cortex failure warning: $(cat err)"
  grep -q "loom global plugin install failed" err || fail "missing loom failure warning: $(cat err)"
  logged \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/cortex/engine/src/cli.ts>" " <agy-install>" " <--global>" \
    "bun in /, given <>" " <--cwd=/>" " <$pluginsDir/loom/engine/src/cli.ts>" " <helper>" " <agy-install>" " <--global>" \
    || fail "both installers must run even when the first fails"

  # 7. loom-agy-sync alias runs sync-agy-plugin.sh from $loomDir in a subshell without changing caller PWD (bash + zsh).
  cat > "$pluginsDir/loom/scripts/sync-agy-plugin.sh" <<'EOF'
#!/bin/sh
echo "sync in $PWD" >> "$LOG"
EOF
  chmod +x "$pluginsDir/loom/scripts/sync-agy-plugin.sh"
  bashAlias=$(sed "s|@PLUGINS DIR@|$pluginsDir|g" "$bashSyncAliasPath")
  zshAlias=$(sed "s|@PLUGINS DIR@|$pluginsDir|g" "$zshSyncAliasPath")
  [ "$bashAlias" = "$zshAlias" ] || fail "bash and zsh loom-agy-sync aliases differ"

  : > "$LOG"
  afterBash=$(cd work && bash -c $'shopt -s expand_aliases\nalias loom-agy-sync='"$(printf '%q' "$bashAlias")"$'\nloom-agy-sync\npwd')
  [ "$afterBash" = "$root/work" ] || fail "bash alias changed caller PWD to $afterBash"
  logged "sync in $pluginsDir/loom" || fail "bash loom-agy-sync did not run in $pluginsDir/loom"

  : > "$LOG"
  printf 'alias loom-agy-sync=%q\nloom-agy-sync\npwd\n' "$zshAlias" > run-zsh-alias.zsh
  afterZsh=$(cd work && zsh "$root/run-zsh-alias.zsh")
  [ "$afterZsh" = "$root/work" ] || fail "zsh alias changed caller PWD to $afterZsh"
  logged "sync in $pluginsDir/loom" || fail "zsh loom-agy-sync did not run in $pluginsDir/loom"

  # 8. The agy wrapper binary sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE iff the unified token file is non-empty.
  login="$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"
  : > "$LOG"
  (cd work && printf 'the prompt' | agy -p "two words" "") > out 2> err
  logged "agy in $root/work, given <the prompt>" " <-p>" " <two words>" " <>" || fail "agy with absent token file"

  mkdir -p "$(dirname "$login")"; : > "$login"
  : > "$LOG"
  (cd work && printf 'the prompt' | agy -p "two words" "") > out 2> err
  logged "agy in $root/work, given <the prompt>" " <-p>" " <two words>" " <>" || fail "agy with empty token file"

  echo token > "$login"
  : > "$LOG"; rc=0
  (cd work && printf 'the prompt' | AGY_EXIT=7 agy -p "two words" "") > out 2> err || rc=$?
  logged "agy in $root/work, given <the prompt>" " <-p>" " <two words>" " <>" " file login: true" || fail "agy with token file"
  [ "$rc" = 7 ] || fail "agy exit code $rc, want 7"
  [ "$(cat out)" = "agy speaks" ] && [ ! -s err ] || fail "agy stdout/stderr mismatch"
  [ -z "''${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" ] || fail "AGY_CLI_FORCE_FILE_TOKEN_STORAGE leaked"

  : > "$LOG"
  (cd work && AGY_CLI_FORCE_FILE_TOKEN_STORAGE=false agy models < /dev/null) > out 2> err
  logged "agy in $root/work, given <>" " <models>" " file login: false" || fail "explicit AGY_CLI_FORCE_FILE_TOKEN_STORAGE override not preserved"
  rm "$login"

  # 9. Obsidian activation: enabled with installer present (including a space in pluginsDir) runs bun
  #    from / with --global and closed stdin using only its own exported PATH.
  run_act obsidian-install.sh <<< 'ignored'
  [ "$rc" = 0 ] && [ ! -s err ] || fail "obsidian install activation: exit $rc, err: $(cat err)"
  logged "bun in /, given <>" " <${obsidianFixtures}/with space/obsidian/scripts/agy-install.ts>" " <--global>" \
    || fail "obsidian install activation log mismatch"

  DRY_RUN=1 run_act obsidian-install.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "obsidian install DRY_RUN=1: exit $rc, log: $(cat "$LOG"), err: $(cat err)"
  grep -q "dry-run" out || fail "obsidian install DRY_RUN=1 did not report dry-run: $(cat out)"

  DRY_RUN="" run_act obsidian-install.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] && [ ! -s err ] || fail "obsidian install DRY_RUN empty: exit $rc, log: $(cat "$LOG"), err: $(cat err)"
  grep -q "dry-run" out || fail "obsidian install DRY_RUN empty did not report dry-run: $(cat out)"

  BUN_EXIT=1 run_act obsidian-install.sh
  [ "$rc" = 0 ] || fail "obsidian failed install aborted activation ($rc)"
  grep -q "obsidian plugin install failed" err || fail "obsidian failed install went unsaid: $(cat err)"

  run_act obsidian-stale.sh
  [ "$rc" = 0 ] && [ ! -s "$LOG" ] || fail "obsidian stale checkout: exit $rc, log: $(cat "$LOG")"
  grep -q "no obsidian agy-install" err || fail "obsidian stale checkout went unsaid: $(cat err)"

  # 10. Subshell isolation: sourcing activation snippets inside a parent shell does not leak PATH
  #     or local variables, and still honors an unexported DRY_RUN variable from HM's activation shell.
  for script in run-both.sh obsidian-install.sh obsidian-prune.sh; do
    : > "$LOG"
    "$BASH_BIN" -euo pipefail -c '
      orig_path="$PATH"
      DRY_RUN=""
      source "$1" >/dev/null
      [ "$PATH" = "$orig_path" ]
      [ ! -v pluginsDir ] && [ ! -v installer ] && [ ! -v target ] && [ ! -v marker ] && [ ! -v cortexDir ] && [ ! -v loomDir ]
    ' _ "$script" || fail "subshell isolation failed for $script"
    [ ! -s "$LOG" ] || fail "unexported DRY_RUN did not skip bun for $script: $(cat "$LOG")"
  done

  # 11. Obsidian prune activation: handles unset/empty/missing HOME, absent ~/.gemini, DRY_RUN,
  #     permission failure, genuine prune, foreign/malformed/symlinked markers, and symlinked ancestors.
  : > "$LOG"; rc=0
  env -u HOME PATH=/nonexistent "$BASH_BIN" -euo pipefail obsidian-prune.sh > out 2> err || rc=$?
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune unset HOME: exit $rc, $(cat out err)"

  HOME="" run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune empty HOME: exit $rc, $(cat out err)"

  HOME="$root/no-such-home" run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune missing HOME: exit $rc, $(cat out err)"

  rm -rf "$HOME/.gemini"
  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -s out ] && [ ! -s err ] || fail "prune absent ~/.gemini: exit $rc, $(cat out err)"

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

  chmod 555 "$target" "$HOME/.gemini/config/plugins"
  run_act obsidian-prune.sh
  chmod 755 "$HOME/.gemini/config/plugins" "$target"
  [ "$rc" = 0 ] && [ -d "$target" ] && [ -f "$target/.obsidian-generated" ] && [ ! -s out ] \
    || fail "prune failure: exit $rc, out: $(cat out)"
  grep -q "failed to prune obsidian plugin" err || fail "prune failure went unsaid: $(cat err)"

  run_act obsidian-prune.sh
  [ "$rc" = 0 ] && [ ! -e "$target" ] && [ ! -s err ] || fail "genuine prune: exit $rc, err: $(cat err)"
  [ -f "$HOME/.gemini/config/plugins/other/plugin.json" ] && [ -f "$HOME/.gemini/antigravity-cli/keep" ] \
    || fail "genuine prune damaged sibling plugin or state"
  [ "$(cat out)" = "agy: pruned obsidian plugin (not in dotfiles.claude.plugins)" ] \
    || fail "genuine prune unexpected stdout: $(cat out)"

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
