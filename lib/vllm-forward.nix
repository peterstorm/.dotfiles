# `vllm-forward [port]`: desktop's inference endpoints on this machine's loopback, for a host with
# no route to the LAN (the work Mac). Runs until ctrl-c.
#
#   localhost:8000 (or [port])  the primary on :8000, through the Access-gated vllm-tcp hostname
#   localhost:8002              WARMIND (warmind-duo-proxy) on :8002, through `ssh desktop`
#
# WARMIND goes over ssh because that path exists already (Access-gated, its own key; `/switch` uses
# it), where a second TCP hostname would need its own Access application and tunnel ingress. An ssh
# session does not survive sleep or a network change, so it is reconnected; cloudflared dials per
# connection and needs no such care. WARMIND's tunnel failing never takes the primary's down, and
# cloudflared ending ends both.
#
# The Access token reaches cloudflared alone, through TUNNEL_SERVICE_TOKEN_* rather than
# --service-token-*: argv is world-readable via ps, and on an EDR-monitored machine it is collected
# telemetry. `accessEnv` is the env file that holds it.
#
# `ssh` comes from PATH, so it is the one that reads this user's config and agent. Tested by
# tests/vllm-forward.nix.
{ pkgs, cloudflared ? pkgs.cloudflared, retrySeconds ? 5 }:
accessEnv:
pkgs.writeShellApplication {
  name = "vllm-forward";
  text = ''
    port="''${1:-8000}"
    warmind_port=8002
    if ! [[ "$port" =~ ^[0-9]+$ ]] || [ "$port" = "$warmind_port" ]; then
      echo "usage: vllm-forward [port]   (default 8000; $warmind_port is WARMIND's)" >&2
      exit 2
    fi

    # shellcheck source=/dev/null
    source ${pkgs.lib.escapeShellArg (toString accessEnv)}
    TUNNEL_SERVICE_TOKEN_ID="$CF_ACCESS_CLIENT_ID" TUNNEL_SERVICE_TOKEN_SECRET="$CF_ACCESS_CLIENT_SECRET" \
      ${cloudflared}/bin/cloudflared access tcp --hostname vllm-tcp.peterstorm.io --url "localhost:$port" &
    primary=$!
    warmind=""
    trap 'kill "$primary" ''${warmind:+"$warmind"} 2>/dev/null || true' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM

    echo "primary -> http://localhost:$port/v1   (ctrl-c to stop)" >&2
    echo "WARMIND -> http://localhost:$warmind_port/v1   (duo-, nano- or glimmer-warmind; answers only while that DUO serves)" >&2
    while kill -0 "$primary" 2>/dev/null; do
      env -u CF_ACCESS_CLIENT_ID -u CF_ACCESS_CLIENT_SECRET \
        ssh -N -o BatchMode=yes -o ConnectTimeout=15 -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
        -L "localhost:$warmind_port:127.0.0.1:8002" desktop </dev/null &
      warmind=$!
      wait -n "$primary" "$warmind" || true
      kill -0 "$primary" 2>/dev/null || break
      echo "vllm-forward: the WARMIND tunnel ended; retrying in ${toString retrySeconds} s (the primary is unaffected)" >&2
      sleep ${toString retrySeconds}
    done
    echo "vllm-forward: cloudflared ended" >&2
    exit 1
  '';
}
