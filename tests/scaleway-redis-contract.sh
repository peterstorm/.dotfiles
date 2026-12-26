#!/usr/bin/env bash
# Contract for k8s/argocd-scaleway/redis: the settings that keep the chatbot's accountability data
# (kustomization.yaml) and that keep others out, since this Redis has no password.
# shellcheck disable=SC2016 # the dollars in single quotes are jq's
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in kustomize yq jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH (nix shell nixpkgs#kustomize nixpkgs#yq-go nixpkgs#jq)"; done

app=$(kustomize build "${REDIS_APP:-$ROOT/k8s/argocd-scaleway/redis}" | yq -o json -I0 . | jq -s 'map({key: .kind, value: .}) | from_entries')
holds() { jq -e ".StatefulSet.spec as \$set | \$set.template.spec.containers[0] as \$redis | $2" >/dev/null <<<"$app" || fail "$1"; }

holds "every write must go to an append-only file" '$redis.args | .[index("--appendonly") + 1] == "yes"'
holds "a full Redis must refuse writes, not drop keys" '$redis.args | .[index("--maxmemory-policy") + 1] == "noeviction"'
holds "its data must be on the persistent volume" '($redis.args | .[index("--dir") + 1]) as $dir
  | any($redis.volumeMounts[]; .mountPath == $dir and .name == $set.volumeClaimTemplates[0].metadata.name)'
holds "it is ready only once it takes commands" '$redis.readinessProbe.exec.command == ["redis-cli", "-e", "ping"]'
holds "a long load must not get it killed" '$redis.livenessProbe.exec.command == ["redis-cli", "ping"]'
holds "only the chatbot namespace may connect" '.NetworkPolicy.spec
  | .podSelector.matchLabels == $set.template.metadata.labels and .policyTypes == ["Ingress"]
  and .ingress == [{from: [{namespaceSelector: {matchLabels: {"kubernetes.io/metadata.name": "chatbot"}}}], ports: [{protocol: "TCP", port: 6379}]}]'
echo "PASS: scaleway redis contract"
