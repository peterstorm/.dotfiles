#!/usr/bin/env bash
# Contract for who may reach the website (k8s/argocd-homelab/dotslash-dev/network-policy.yaml): the Cloudflare
# tunnel, and nothing else. As long as the tunnel uses the node's network the rule is not what lets it in, so a
# renamed label, namespace or port would go unnoticed until the day it gets an address of its own, and then take
# the site down. At the end this test runs itself on wrong manifests, each of which must fail.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APPS=${APPS_UNDER_TEST:-$ROOT/k8s/argocd-homelab}
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in yq jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#yq-go nixpkgs#jq)"; done
json() { yq -o json -I0 . "$APPS/$1"; }

# Argo CD puts each folder in the namespace of the same name.
tunnel=$(json cloudflared/deployment.yaml | jq -c '.spec.template.metadata.labels')
site=$(json dotslash-dev/deployment.yaml)
wanted=$(jq -n --argjson tunnel "$tunnel" --argjson site "$site" '{
  podSelector: { matchLabels: $site.spec.template.metadata.labels },
  policyTypes: ["Ingress", "Egress"],
  ingress: [{
    from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "cloudflared" } }, podSelector: { matchLabels: $tunnel } }],
    ports: [{ port: $site.spec.template.spec.containers[0].ports[0].containerPort, protocol: "TCP" }]
  }],
  egress: []
}')
json dotslash-dev/network-policy.yaml | jq -e --argjson wanted "$wanted" '.kind == "NetworkPolicy" and .spec == $wanted' >/dev/null \
  || fail "only the tunnel may reach the site, on the port it listens to, and the site may reach nothing"
printf 'PASS: only the tunnel may reach the website\n'
[ -z "${APPS_UNDER_TEST:-}" ] || exit 0

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
broken() { # WHAT FILE YQ-EXPRESSION
  rm -rf "$tmp/apps"; mkdir "$tmp/apps"; cp -r "$APPS/cloudflared" "$APPS/dotslash-dev" "$tmp/apps/"
  yq -i "$3" "$tmp/apps/$2"
  if cmp -s "$APPS/$2" "$tmp/apps/$2"; then fail "nothing was broken: $1"; fi
  if APPS_UNDER_TEST=$tmp/apps bash "${BASH_SOURCE[0]}" >/dev/null 2>&1; then fail "not noticed: $1"; fi
}
policy=dotslash-dev/network-policy.yaml
broken "a tunnel with another label" cloudflared/deployment.yaml '.spec.template.metadata.labels.app = "tunnel"'
broken "a site on another port" dotslash-dev/deployment.yaml '.spec.template.spec.containers[0].ports[0].containerPort = 8080'
broken "a site with another label" dotslash-dev/deployment.yaml '.spec.template.metadata.labels.app = "site"'
broken "another namespace" $policy '.spec.ingress[0].from[0].namespaceSelector.matchLabels["kubernetes.io/metadata.name"] = "default"'
broken "every pod of the namespace" $policy 'del(.spec.ingress[0].from[0].podSelector)'
broken "everybody" $policy 'del(.spec.ingress[0].from)'
broken "one more that may" $policy '.spec.ingress[0].from += [{"podSelector": {}}]'
broken "no rule for what comes in" $policy '.spec.policyTypes = ["Egress"]'
broken "a site that may reach everything" $policy '.spec.egress = [{}]'
printf 'PASS: 9 wrong ones noticed\n'
