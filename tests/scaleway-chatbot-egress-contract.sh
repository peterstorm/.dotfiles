#!/usr/bin/env bash
# Contract for k8s/argocd-scaleway/chatbot/networkpolicy.yaml: what each pod of the namespace may connect to,
# worked out from the policies the way Kubernetes does (a pod gets the sum of the policies that select it),
# and that the names and addresses in them are the real ones. A mistake in either direction is silent: too
# much is never noticed, too little shows on the running node only. That Cilium enforces it was tried in a VM.
# shellcheck disable=SC2016 # the dollars in single quotes are jq's
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHATBOT=$ROOT/k8s/argocd-scaleway/chatbot
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in yq jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#yq-go nixpkgs#jq)"; done

# EGRESS_POLICY replaces the file, to test this test.
policies=$(yq -o json -I0 . "${EGRESS_POLICY:-$CHATBOT/networkpolicy.yaml}" | jq -s .)
json() { yq -o json -I0 . "$1"; }

# reach LABELS: one line per destination and port that a pod with these labels may connect to.
reach() {
  jq -r --argjson pod "$1" '
    def selects($s): (($s.matchLabels // {}) | to_entries | all($pod[.key] == .value))
      and (($s.matchExpressions // []) | all(if .operator == "In" then .key as $k | .values | index($pod[$k]) != null else error("operator \(.operator)") end));
    def labels: (.matchLabels // error("a selector without labels")) | to_entries | map("\(.key)=\(.value)") | join(",");
    def target: if .ipBlock then .ipBlock.cidr + (if .ipBlock.except then " except " + (.ipBlock.except | join(" ")) else "" end)
      else "\(.namespaceSelector | labels) \(.podSelector | labels)" end;
    [.[] | select(selects(.spec.podSelector))] | if any(.spec.policyTypes == ["Egress"]) then . else error("not restricted") end
    | .[].spec.egress // [] | .[] | (.to // error("a rule for every destination"))[] as $to | (.ports // error("a rule for every port"))[]
    | "\($to | target) \(.protocol)/\(.port)\(if .endPort then "-\(.endPort)" else "" end)"' <<<"$policies" | LC_ALL=C sort
}
may() { # may WHO LABELS LINE...: exactly these
  local who=$1 labels=$2 got; shift 2
  got=$(reach "$labels") || fail "$who: cannot work out what it may reach"
  diff <(printf '%s\n' "$@" | sed '/^$/d' | LC_ALL=C sort) <(printf '%s\n' "$got" | sed '/^$/d') >&2 || fail "$who may connect to something else than expected (> is what the policies allow)"
}

subnet=$(jq -re .private_subnet "$ROOT/machines/scaleway/network.json")
kube='kubernetes.io/metadata.name'
dns="$kube=kube-system k8s-app=kube-dns"
# The ranges of ADR-0069 in the chatbot repo (src/domain/ssrf-guard.ts).
private='0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4'
labels_of() { json "$1" | jq -ce .spec.template.metadata.labels; }

may "the server" "$(labels_of "$CHATBOT/deployment.yaml")" "$dns UDP/53" "$dns TCP/53" "$subnet TCP/5432" \
  "$kube=redis app=redis TCP/6379" "0.0.0.0/0 except $private TCP/80" "0.0.0.0/0 except $private TCP/443"
may "the migrations" "$(labels_of "$CHATBOT/migrate-job.yaml")" "$dns UDP/53" "$dns TCP/53" "$subnet TCP/5432"
may "any other pod" '{"acme.cert-manager.io/http01-solver":"true"}' ""

# Redis is where the policy and the settings say it is.
json "$ROOT/k8s/argocd-scaleway/redis/statefulset.yaml" | jq -e '.spec.template.metadata.labels.app == "redis"' >/dev/null || fail "Redis's pod has another label"
grep -qx 'REDIS_URL=redis://redis.redis.svc:6379' "$CHATBOT/settings.env" || fail "REDIS_URL names another Redis than the policy"
# In force before the first pod, and part of what Argo CD applies.
jq -e 'all(.[]; .kind == "NetworkPolicy" and .metadata.annotations["argocd.argoproj.io/sync-wave"] == "-2")' >/dev/null <<<"$policies" || fail "every policy must be there before the migrations run"
json "$CHATBOT/kustomization.yaml" | jq -e '.resources | index("networkpolicy.yaml") != null' >/dev/null || fail "kustomization.yaml leaves the policies out"
echo "PASS: scaleway chatbot egress contract"
