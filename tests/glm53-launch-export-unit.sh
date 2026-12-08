#!/usr/bin/env bash
# Unit test for scripts/inference/glm53/launch-glm53-export.sh. The launcher runs
# from a throwaway git repository holding a copy of the glm53 directory; ssh is a
# stub that runs the remote command locally with stub setsid/pgrep first on PATH,
# so nothing reaches desktop and no driver really starts.
# shellcheck disable=SC2034 # out/result/started are read inside check's eval strings
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GLM53="scripts/inference/glm53"

failures=0
cases=0
check() {
  cases=$((cases + 1))
  if ! eval "$2"; then
    failures=$((failures + 1))
    echo "FAIL $1" >&2
  fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# --- a repository with the files the launch path needs ------------------------------

REPO="$TMP/repo"
mkdir -p "$REPO/$GLM53"
cp "$ROOT/$GLM53/launch-glm53-export.sh" "$ROOT/$GLM53/hyperflare-variants.sh" \
   "$ROOT/$GLM53/stop-and-export-glm53-hyperflare.sh" "$REPO/$GLM53/"
# The exporter and the cutover switcher a launch names: committed files of the directory.
printf '#!/usr/bin/env bash\nexit 0\n' > "$REPO/$GLM53/export-glm53-test.sh"
printf '#!/usr/bin/env bash\nexit 0\n' > "$REPO/$GLM53/switch-glm53-test.sh"
# What else ships with them: the shared libraries the cutover scripts source and the
# machine file the workstation gate walks up to find (repo-relative, as in a checkout).
mkdir -p "$REPO/scripts/inference/shared" "$REPO/machines/desktop"
echo '# shared stub' > "$REPO/scripts/inference/shared/inference-api-key.sh"
echo '{ gpuPowerLimitWatts = 400; }' > "$REPO/machines/desktop/default.nix"
git -C "$REPO" init -q
git -C "$REPO" -c user.name=t -c user.email=t@t add -A
git -C "$REPO" -c user.name=t -c user.email=t@t commit -qm snapshot
SHA="$(git -C "$REPO" rev-parse --short=12 HEAD)"
LAUNCH="$REPO/$GLM53/launch-glm53-export.sh"

# --- stubs ---------------------------------------------------------------------------

REMOTE="$TMP/remote"   # desktop's REMOTE_BASE
STUBS="$TMP/stubs"
mkdir -p "$REMOTE" "$STUBS"

# ssh: log the call, run the last argument (the remote command) locally.
cat > "$TMP/ssh" <<EOF
#!/usr/bin/env bash
echo call >> "$TMP/ssh-calls.txt"
PATH="$STUBS:\$PATH" exec bash -c "\${!#}"
EOF
chmod +x "$TMP/ssh"

# pgrep: exits with the code in pgrep-rc.txt (0 = a driver is running).
cat > "$STUBS/pgrep" <<EOF
#!/usr/bin/env bash
rc="\$(cat "$TMP/pgrep-rc.txt")"
[ "\$rc" = 0 ] && echo "4242 bash /tmp/glm53-export-x/stop-and-export-glm53-hyperflare.sh v16"
exit "\$rc"
EOF
# setsid: records what it would start and the environment the driver would get, writes
# the driver's verdict, if any, then keeps running like a real 20-minute export (bounded
# so a regression cannot wedge the suite).
cat > "$STUBS/setsid" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "$TMP/started.txt"
echo "wrapper=\${EXPORT_WRAPPER:-} cutover=\${START_AFTER_EXPORT:-} pcie=\${PCIE_PERF_CHECK:-}" >> "$TMP/started-env.txt"
[ -s "$TMP/verdict.txt" ] && cat "$TMP/verdict.txt" > "\$STATUS_FILE"
sleep "\$(cat "$TMP/driver-seconds.txt" 2>/dev/null || echo 0)"
exit 0
EOF
chmod +x "$STUBS/pgrep" "$STUBS/setsid"

# launch VARIANT: run the launcher against the stubs; sets $result and $out. The exporter
# defaults to the test repo's; WRAPPER= (empty) or WRAPPER=name overrides it, and a
# START_AFTER_EXPORT / CUTOVER_PCIE_PERF_CHECK in front of the call reaches the launcher.
launch() {
  rm -f "$TMP/ssh-calls.txt" "$TMP/started.txt" "$TMP/started-env.txt"
  out="$(SSH="$TMP/ssh" REMOTE_BASE="$REMOTE" PREFLIGHT_WAIT_SECONDS=3 \
    EXPORT_WRAPPER_NAME="${WRAPPER-export-glm53-test.sh}" bash "$LAUNCH" "$@" 2>&1)" \
    && result=0 || result=$?
}
fresh() {
  echo 1 > "$TMP/pgrep-rc.txt"
  echo "2026-11-15T10:00:00Z preflight ok: /models/glm53-hyperflare/glm53-uncensored (167 GiB), 300 GiB free" > "$TMP/verdict.txt"
}
SNAP="$REMOTE/glm53-export-$SHA"

# --- refusals before desktop is touched ----------------------------------------------

fresh
launch
check "no variant: usage, status 2" '[ "$result" = 2 ] && grep -q "usage:" <<<"$out"'

fresh
launch cyber-hybrid-bf16
check "unknown (retired) variant: status 2, names the known ones" \
  '[ "$result" = 2 ] && grep -q "known: v16 uncensored" <<<"$out"'
check "unknown variant: desktop never contacted" '[ ! -f "$TMP/ssh-calls.txt" ]'

# Regression, 2026-12-08: a bare launch ran v16's exporter (the old default) on a machine
# serving v17. The exporter is named every time; what it may be named is a plain file.
fresh
WRAPPER= launch uncensored
check "no exporter named: refused with status 2, listing the exporters here" \
  '[ "$result" = 2 ] && grep -q "EXPORT_WRAPPER_NAME is required" <<<"$out" && grep -q "export-glm53-test.sh" <<<"$out"'
check "no exporter named: desktop never contacted" '[ ! -f "$TMP/ssh-calls.txt" ]'

for bad in '../evil.sh' 'export-glm53-x/../../evil.sh' 'export-glm53-a b.sh' "export-glm53-x';id;'.sh" 'export-glm53-x.sh;id'; do
  fresh
  WRAPPER="$bad" launch uncensored
  check "exporter name $bad: refused with status 2" '[ "$result" = 2 ] && grep -q "plain export-glm53-" <<<"$out"'
  check "exporter name $bad: desktop never contacted" '[ ! -f "$TMP/ssh-calls.txt" ]'
done

fresh
WRAPPER=export-glm53-nope.sh launch uncensored
check "an exporter that is not in the snapshot: refused with status 1" \
  '[ "$result" = 1 ] && grep -q "export-glm53-nope.sh is not in this directory" <<<"$out" && [ ! -f "$TMP/ssh-calls.txt" ]'

for bad in '../x.sh' 'switch-glm53-x/../y.sh' "switch-glm53-x';id;'.sh" 'export-glm53-test.sh'; do
  fresh
  START_AFTER_EXPORT="$bad" launch uncensored
  check "cutover name $bad: refused with status 2, desktop never contacted" \
    '[ "$result" = 2 ] && grep -q "plain switch-glm53-" <<<"$out" && [ ! -f "$TMP/ssh-calls.txt" ]'
done
fresh
START_AFTER_EXPORT=switch-glm53-nope.sh launch uncensored
check "a cutover switcher that is not in the snapshot: refused with status 1" \
  '[ "$result" = 1 ] && grep -q "switch-glm53-nope.sh is not in this directory" <<<"$out" && [ ! -f "$TMP/ssh-calls.txt" ]'
fresh
CUTOVER_PCIE_PERF_CHECK=maybe launch uncensored
check "a PCIe choice other than bypass or enforce: refused with status 2" \
  '[ "$result" = 2 ] && grep -q "must be bypass or enforce" <<<"$out" && [ ! -f "$TMP/ssh-calls.txt" ]'

fresh
echo "# local edit" >> "$REPO/$GLM53/hyperflare-variants.sh"
launch uncensored
check "uncommitted changes: refused" '[ "$result" = 1 ] && grep -q "uncommitted changes" <<<"$out"'
check "uncommitted changes: desktop never contacted" '[ ! -f "$TMP/ssh-calls.txt" ]'
git -C "$REPO" checkout -q -- "$GLM53/hyperflare-variants.sh"

# What ships beyond the directory is HEAD's too: an edit to it is refused the same way.
for shipped_path in machines/desktop/default.nix scripts/inference/shared/inference-api-key.sh; do
  fresh
  echo "# local edit" >> "$REPO/$shipped_path"
  launch uncensored
  check "uncommitted $shipped_path: refused, desktop never contacted" \
    '[ "$result" = 1 ] && grep -q "uncommitted changes" <<<"$out" && [ ! -f "$TMP/ssh-calls.txt" ]'
  git -C "$REPO" checkout -q -- "$shipped_path"
done

# --- refusals on desktop -------------------------------------------------------------

fresh
echo 0 > "$TMP/pgrep-rc.txt"
launch uncensored
check "a running driver: refused, shown" '[ "$result" = 1 ] && grep -q "already running" <<<"$out" && grep -q 4242 <<<"$out"'
check "a running driver: nothing shipped or started" '[ ! -d "$SNAP" ] && [ ! -f "$TMP/started.txt" ]'

fresh
echo 255 > "$TMP/pgrep-rc.txt"
launch uncensored
check "no answer from desktop: refused, not assumed idle" \
  '[ "$result" = 1 ] && grep -q "could not ask" <<<"$out" && [ ! -f "$TMP/started.txt" ]'

# --- the launch ----------------------------------------------------------------------

fresh
launch uncensored
check "launch succeeds on a preflight ok" '[ "$result" = 0 ] && grep -q "preflight ok" <<<"$out"'

# Regression, 2026-11-15: the backgrounded launch subshell kept ssh's stdout open, so the
# launcher returned only when the driver ended. A driver that runs on must not hold it.
echo 20 > "$TMP/driver-seconds.txt"
started=$SECONDS
launch uncensored
check "the launcher returns while the driver is still running" \
  '[ "$result" = 0 ] && [ $((SECONDS - started)) -lt 10 ]'
rm -f "$TMP/driver-seconds.txt"
check "the snapshot is HEAD's glm53 directory, whole (variant table beside the driver)" \
  'diff -r "$SNAP/$GLM53" "$REPO/$GLM53" >/dev/null && [ -r "$SNAP/$GLM53/hyperflare-variants.sh" ]'
# Regression, 2026-12-08: the first v18 window's cutover would have died from the snapshot,
# which carried neither ../shared (sourced) nor the machine file (the workstation gate).
check "the snapshot carries ../shared and the machine file, repo-relative" \
  '[ -r "$SNAP/scripts/inference/shared/inference-api-key.sh" ] && [ -r "$SNAP/machines/desktop/default.nix" ]'
check "the driver starts from the snapshot with the variant" \
  '[ "$(cat "$TMP/started.txt")" = "nohup bash $SNAP/$GLM53/stop-and-export-glm53-hyperflare.sh uncensored" ]'
check "no half-extracted snapshot is left" '[ -z "$(find "$REMOTE" -maxdepth 1 -name "glm53-export-$SHA.*")" ]'

# The driver is handed the exporter, and the cutover and the PCIe choice only when asked.
fresh
START_AFTER_EXPORT=switch-glm53-test.sh CUTOVER_PCIE_PERF_CHECK=bypass launch uncensored
check "the driver is handed the exporter, the cutover and the PCIe choice" \
  '[ "$result" = 0 ] && [ "$(cat "$TMP/started-env.txt")" = "wrapper=$SNAP/$GLM53/export-glm53-test.sh cutover=$SNAP/$GLM53/switch-glm53-test.sh pcie=bypass" ]'
check "the launch line names the exporter and the cutover" \
  'grep -q "wrapper export-glm53-test.sh, cutover switch-glm53-test.sh" <<<"$out"'
fresh
launch uncensored
check "without a cutover the driver is handed only the exporter" \
  '[ "$(cat "$TMP/started-env.txt")" = "wrapper=$SNAP/$GLM53/export-glm53-test.sh cutover= pcie=" ]'

touch "$SNAP/marker"
fresh
launch uncensored
check "a relaunch at the same commit reuses the snapshot" '[ "$result" = 0 ] && [ -f "$SNAP/marker" ]'

fresh
echo "2026-11-15T10:00:00Z aborted before stopping anything: disk: the package needs ~167 GiB + 10%, /models/glm53-hyperflare has 142 GiB free" > "$TMP/verdict.txt"
launch uncensored
check "a refused preflight fails the launch with its reason" \
  '[ "$result" = 1 ] && grep -q "has 142 GiB free" <<<"$out" && grep -q "refused before stopping anything" <<<"$out"'

# The driver never writes a verdict, and a previous run's "preflight ok" is still
# on disk: the launcher must not report that as this run's success.
fresh
: > "$TMP/verdict.txt"
echo "2026-11-14T09:00:00Z preflight ok: stale, from the last run" > "$REMOTE/glm-export-uncensored.status"
launch uncensored
check "no verdict in time fails the launch, pointing at the driver log" \
  '[ "$result" = 1 ] && grep -q "no preflight verdict" <<<"$out" && grep -q "glm-export-uncensored.driver.log" <<<"$out"'
check "a previous run's status is never read as this run's verdict" '! grep -q stale <<<"$out"'

if [ "$failures" -ne 0 ]; then
  echo "launch-export unit: $failures of $cases checks FAILED" >&2
  exit 1
fi
echo "launch-export unit: PASS ($cases checks)"
