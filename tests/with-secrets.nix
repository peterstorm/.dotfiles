# Check for lib/with-secrets.nix, run against fake env files in the build
# sandbox (no sops). Build: nix build .#checks.<system>.with-secrets
{ pkgs, lib }:
let
  alpha = pkgs.writeText "alpha-env" ''
    export ALPHA_ONE='a1'
    export ALPHA_TWO='a two'
  '';
  beta = pkgs.writeText "beta-env" ''
    export BETA='b'
  '';
  withSecrets = import ../lib/with-secrets.nix { inherit pkgs lib; } {
    inherit alpha beta;
  };
in
pkgs.runCommand "with-secrets-check" { nativeBuildInputs = [ withSecrets ]; } ''
  set -u
  fail() { echo "FAIL: $*" >&2; exit 1; }
  # Prints which of the fake variables the child sees, in a fixed order.
  seen='for v in ALPHA_ONE ALPHA_TWO BETA; do printenv "$v" >/dev/null && printf "%s " "$v"; done; echo .'

  # Only the named sets reach the child.
  [ "$(with-secrets alpha -- sh -c "$seen")" = "ALPHA_ONE ALPHA_TWO ." ] || fail "alpha only"
  [ "$(with-secrets beta -- sh -c "$seen")" = "BETA ." ] || fail "beta only"
  [ "$(with-secrets alpha beta -- sh -c "$seen")" = "ALPHA_ONE ALPHA_TWO BETA ." ] || fail "alpha+beta"
  [ "$(with-secrets alpha -- sh -c 'printf %s "$ALPHA_TWO"')" = "a two" ] || fail "value with space"

  # Usage errors and unknown sets are refused with exit 2, never defaulted.
  # stdenv runs this under `set -e -o pipefail`, so capture expected failures.
  expect2() { rc=0; "$@" >/dev/null 2>&1 || rc=$?; [ "$rc" = 2 ] || fail "expected exit 2, got $rc: $*"; }
  expect2 with-secrets nope -- true
  expect2 with-secrets alpha true
  expect2 with-secrets alpha --
  expect2 with-secrets -- true
  expect2 with-secrets
  msg=$(with-secrets nope -- true 2>&1 || true)
  case "$msg" in *"known: alpha, beta"*) ;; *) fail "unknown-set message lists sets: $msg" ;; esac

  # The child's exit status and argv pass through unchanged.
  rc=0; with-secrets alpha -- sh -c 'exit 7' || rc=$?
  [ "$rc" = 7 ] || fail "exit status passthrough ($rc)"
  [ "$(with-secrets alpha -- printf '[%s]' 'a b' "c'd" "")" = "[a b][c'd][]" ] || fail "argv passthrough"

  # Nothing leaks into the caller.
  with-secrets alpha beta -- true
  [ -z "''${ALPHA_ONE:-}''${BETA:-}" ] || fail "leaked into parent"

  echo ok > $out
''
