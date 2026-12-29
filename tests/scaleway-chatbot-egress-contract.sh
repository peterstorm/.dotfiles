#!/usr/bin/env bash
# Contract for the network policies of k8s/argocd-scaleway/chatbot: what each pod of the namespace may connect
# to, worked out from every policy in kustomization.yaml the way Kubernetes does (a pod gets the sum of the
# policies that select it). The private subnet, the pods' labels, Redis's label and its address are compared
# with where they are set. Not so the database's port, which scripts/seal-scaleway-chatbot.sh compares, and the
# labels of the cluster's DNS. A mistake in either direction is silent: too much is never noticed, too little
# shows on the running node only. That Cilium enforces it was tried in a VM (tests/scaleway-trial). At the end
# this test runs itself on wrong policies, each of which must fail.
# shellcheck disable=SC2016 # the dollars in single quotes are jq's
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHATBOT=${CHATBOT_UNDER_TEST:-$ROOT/k8s/argocd-scaleway/chatbot}
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in yq jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#yq-go nixpkgs#jq)"; done

json() { yq -o json -I0 . "$1"; }
files=$(json "$CHATBOT/kustomization.yaml" | jq -re '.resources[]')
policies=$(for file in $files; do json "$CHATBOT/$file"; done | jq -s 'map(select(.kind == "NetworkPolicy"))')

# reach LABELS: one line per destination and port that a pod with these labels may connect to.
reach() {
  jq -r --argjson pod "$1" '
    def selects($s): (($s.matchLabels // {}) | to_entries | all($pod[.key] == .value))
      and (($s.matchExpressions // []) | all(if .operator == "In" then .key as $k | .values | index($pod[$k]) != null else error("operator \(.operator)") end));
    def labels: (.matchLabels // error("a selector without labels")) | to_entries | map("\(.key)=\(.value)") | join(",");
    def target: if .ipBlock then .ipBlock.cidr + (if .ipBlock.except then " except " + (.ipBlock.except | join(" ")) else "" end)
      else "\(.namespaceSelector | labels) \(.podSelector | labels)" end;
    [.[] | select(selects(.spec.podSelector))] | if any(.spec.policyTypes == ["Egress"]) then . else error("not restricted") end
    | def some($what): if (. // []) == [] then error("a rule for every \($what)") else .[] end; # an empty list means all of them
      .[].spec.egress // [] | .[] | (.to | some("destination")) as $to | (.ports | some("port"))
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
labels_of() { json "$1" | jq -ce '.spec.template.metadata.labels'; }

may "the server" "$(labels_of "$CHATBOT/deployment.yaml")" "$dns UDP/53" "$dns TCP/53" "$subnet TCP/5432" \
  "$kube=redis app=redis TCP/6379" "0.0.0.0/0 except $private TCP/80" "0.0.0.0/0 except $private TCP/443"
may "the migrations" "$(labels_of "$CHATBOT/migrate-job.yaml")" "$dns UDP/53" "$dns TCP/53" "$subnet TCP/5432"
# Each customer whose website has such a file has a job of its own.
updates=$(for file in $files; do json "$CHATBOT/$file"; done | jq -c 'select(.kind == "CronJob") | .spec.jobTemplate.spec.template.metadata.labels // {}')
[ -n "$updates" ] || fail "no knowledge update"
while read -r labels; do
  may "a knowledge update" "$labels" "$dns UDP/53" "$dns TCP/53" "$subnet TCP/5432" "0.0.0.0/0 except $private TCP/443"
done <<<"$updates"
may "any other pod" '{"acme.cert-manager.io/http01-solver":"true"}' ""

# Redis is where the policy and the settings say it is.
json "$ROOT/k8s/argocd-scaleway/redis/statefulset.yaml" | jq -e '.spec.template.metadata.labels.app == "redis"' >/dev/null || fail "Redis's pod has another label"
grep -qx 'REDIS_URL=redis://redis.redis.svc:6379' "$CHATBOT/settings.env" || fail "REDIS_URL names another Redis than the policy"
# In force before the first pod.
jq -e 'all(.[]; .metadata.annotations["argocd.argoproj.io/sync-wave"] == "-2")' >/dev/null <<<"$policies" || fail "every policy must be there before the migrations run"
[ -z "${CHATBOT_UNDER_TEST:-}" ] || exit 0

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
wrong=0
broken() { # broken WHAT FILE YQ-EXPRESSION: with that change this test must fail
  rm -rf "$tmp/chatbot"; cp -R "$CHATBOT" "$tmp/chatbot"
  yq -i "$3" "$tmp/chatbot/$2"
  if cmp -s "$CHATBOT/$2" "$tmp/chatbot/$2"; then fail "'$1' changes nothing"; fi
  if CHATBOT_UNDER_TEST="$tmp/chatbot" bash "$0" >/dev/null 2>&1; then fail "it does not see $1"; fi
  wrong=$((wrong + 1))
}
web='select(.metadata.name == "egress-to-redis-and-web").spec' both='select(.metadata.name == "egress-to-dns-and-database").spec'
knowledge='select(.metadata.name == "egress-knowledge-to-web").spec'
broken "one more port" networkpolicy.yaml "($web.egress[1].ports) += [{\"protocol\": \"TCP\", \"port\": 22}]"
broken "a range of ports" networkpolicy.yaml "($web.egress[1].ports[0].endPort) = 443"
broken "a private range let through" networkpolicy.yaml "del($web.egress[1].to[0].ipBlock.except[1])"
broken "a rule without destinations" networkpolicy.yaml "del($web.egress[1].to)"
broken "a rule with an empty list of destinations" networkpolicy.yaml "($web.egress[1].to) = []"
broken "a rule with an empty list of ports" networkpolicy.yaml "($web.egress[1].ports) = []"
broken "the web for every pod" networkpolicy.yaml "($web.podSelector) = {}"
broken "a private range let through for the knowledge update" networkpolicy.yaml "del($knowledge.egress[0].to[0].ipBlock.except[1])"
broken "Redis and more for the knowledge update" networkpolicy.yaml "($web.podSelector) = {\"matchExpressions\": [{\"key\": \"app\", \"operator\": \"In\", \"values\": [\"chatbot\", \"chatbot-knowledge\"]}]}"
broken "no web for the knowledge update" networkpolicy.yaml "del($knowledge.egress)"
broken "the database for the server only" networkpolicy.yaml "($both.podSelector.matchExpressions[0].values) = [\"chatbot\"]"
broken "no policy that restricts every pod" networkpolicy.yaml 'del(select(.metadata.name == "no-egress"))'
broken "policies that Argo CD does not apply" kustomization.yaml 'del(.resources[] | select(. == "networkpolicy.yaml"))'
broken "a policy that comes too late" networkpolicy.yaml 'del(.metadata.annotations)'
broken "a policy in another file" service.yaml '(., {"kind": "NetworkPolicy", "metadata": {"name": "more", "annotations": {"argocd.argoproj.io/sync-wave": "-2"}}, "spec": {"podSelector": {}, "policyTypes": ["Egress"], "egress": [{"to": [{"ipBlock": {"cidr": "10.0.0.0/8"}}], "ports": [{"protocol": "TCP", "port": 80}]}]}}) | split_doc'
broken "another customer's knowledge update that no policy knows" knowledge-dotslash.yaml '(., . * {"metadata": {"name": "chatbot-knowledge-other"}, "spec": {"jobTemplate": {"spec": {"template": {"metadata": {"labels": {"app": "other"}}}}}}}) | split_doc'
broken "another name for the server's pods" deployment.yaml '.spec.template.metadata.labels.app = "server"'
printf 'PASS: scaleway chatbot egress contract (%s wrong ones seen)\n' "$wrong"
