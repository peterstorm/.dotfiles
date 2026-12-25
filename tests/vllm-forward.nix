# Check for lib/vllm-forward.nix, with fake cloudflared and ssh in the build sandbox (no network,
# no sops). Build: nix build .#checks.<system>.vllm-forward
{ pkgs }:
let
  accessEnv = pkgs.writeText "access-env" ''
    export CF_ACCESS_CLIENT_ID='the-id'
    export CF_ACCESS_CLIENT_SECRET='the-secret'
  '';
  # Each fake logs its argv and the secrets it can see, then runs until killed (or, for ssh, ends
  # at once while $STATE/ssh-fails exists).
  cloudflared = pkgs.writeShellScriptBin "cloudflared" ''
    echo "$* id=$TUNNEL_SERVICE_TOKEN_ID secret=$TUNNEL_SERVICE_TOKEN_SECRET" >> "$STATE/cloudflared.log"
    echo $$ > "$STATE/cloudflared.pid"
    exec sleep 60
  '';
  ssh = pkgs.writeShellScriptBin "ssh" ''
    echo "$* leaked=''${TUNNEL_SERVICE_TOKEN_SECRET:-}''${CF_ACCESS_CLIENT_SECRET:-}." >> "$STATE/ssh.log"
    [ ! -e "$STATE/ssh-fails" ] || exit 255
    echo $$ > "$STATE/ssh.pid"
    exec sleep 60
  '';
  forward = import ../lib/vllm-forward.nix { inherit pkgs cloudflared; retrySeconds = 1; } accessEnv;
in
pkgs.runCommand "vllm-forward-check" { nativeBuildInputs = [ forward ssh ]; } ''
  fail() { echo "FAIL: $*" >&2; exit 1; }
  within() { for _ in $(seq 1 100); do eval "$1" && return 0; sleep 0.1; done; fail "timed out: $1"; }
  gone() { ! kill -0 "$1" 2>/dev/null; }
  fresh() { export STATE="$PWD/$1"; mkdir "$STATE"; touch "$STATE/ssh.log"; }
  up() { within '[ -s "$STATE/cloudflared.pid" ] && [ -s "$STATE/ssh.pid" ]'; }

  # Both tunnels come up, on the ports Pi's catalog names; only cloudflared gets the token.
  fresh both; vllm-forward 2>"$STATE/err" & main=$!; up
  grep -Fxq "access tcp --hostname vllm-tcp.peterstorm.io --url localhost:8000 id=the-id secret=the-secret" "$STATE/cloudflared.log" || fail "cloudflared: $(cat "$STATE/cloudflared.log")"
  grep -Fq -- "-L localhost:8002:127.0.0.1:8002 desktop leaked=." "$STATE/ssh.log" || fail "ssh: $(cat "$STATE/ssh.log")"
  # Stopping it stops both.
  kill -TERM $main; rc=0; wait $main || rc=$?; [ $rc = 143 ] || fail "TERM exit $rc"
  within 'gone $(cat "$STATE/cloudflared.pid") && gone $(cat "$STATE/ssh.pid")'

  # A dropped WARMIND tunnel is reconnected, and the primary's never restarts.
  fresh drop; vllm-forward 9000 2>"$STATE/err" & main=$!; up
  grep -Fq "localhost:9000 " "$STATE/cloudflared.log" || fail "custom port"
  touch "$STATE/ssh-fails"; kill "$(cat "$STATE/ssh.pid")"
  within '[ $(wc -l < "$STATE/ssh.log") -ge 3 ]'
  rm "$STATE/ssh-fails" "$STATE/ssh.pid"; up
  [ "$(wc -l < "$STATE/cloudflared.log")" = 1 ] && ! gone "$(cat "$STATE/cloudflared.pid")" || fail "the primary's tunnel was disturbed"
  # cloudflared ending ends the command, and WARMIND's tunnel with it.
  kill "$(cat "$STATE/cloudflared.pid")"; rc=0; wait $main || rc=$?; [ $rc = 1 ] || fail "cloudflared-ended exit $rc"
  within 'gone $(cat "$STATE/ssh.pid")'

  # A bad port, or WARMIND's own, is refused before anything starts.
  fresh bad
  for p in 8002 abc 80x; do rc=0; vllm-forward "$p" 2>/dev/null || rc=$?; [ $rc = 2 ] || fail "port '$p' exit $rc"; done
  [ ! -e "$STATE/cloudflared.log" ] || fail "a refused port started cloudflared"
  echo ok > $out
''
