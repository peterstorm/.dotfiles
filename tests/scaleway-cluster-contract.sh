#!/usr/bin/env bash
# Contract for machines/scaleway/k3s.nix: what a trial in a VM showed the chatbot's rollout and ingress
# depend on, and that the versions it repeats from the homelab's Terraform still match. A mistake in any of
# these builds without complaint and shows only on the running node.
# shellcheck disable=SC2016 # the dollars in single quotes are jq's
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOMELAB=$ROOT/k8s/terraform-homelab
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
for tool in nix jq; do command -v "$tool" >/dev/null || fail "needs $tool on PATH"; done

# K3S_JSON replaces the evaluation, to test this test.
if [ -n "${K3S_JSON:-}" ]; then k3s=$(cat "$K3S_JSON"); else
  # The charts as this repo defines them: the option itself keeps only the packaged result.
  k3s=$(nix eval --json "$ROOT#nixosConfigurations.scaleway" --apply 's: {
    flags = s.config.services.k3s.extraFlags;
    charts = builtins.mapAttrs (_: c: { inherit (c) version values; })
      (builtins.foldl'\'' (a: b: a // b) { } s.options.services.k3s.autoDeployCharts.definitions);
    appset = s.config.services.k3s.manifests.argocd-root-appset.content; }')
fi
holds() { jq -e "$2" >/dev/null <<<"$k3s" || fail "$1"; }

holds "Cilium must serve HTTP on node port 80 and HTTPS on 443" \
  '.charts.cilium.values.ingressController | .enabled and .service.type == "NodePort" and .service.insecureNodePort == 80 and .service.secureNodePort == 443'
holds "the API server and Cilium must allow the same node ports, 80 and 443 among them" \
  '(.charts.cilium.values.nodePort.range | split(",") | map(tonumber)) as [$from, $to]
   | $from <= 80 and $to >= 443 and (.flags | tostring | contains("--service-node-port-range=\($from)-\($to)"))'
holds "a retried sync must take the newest commit" '[.appset | .. | objects | .retry? // empty] | length == 1 and .[0].refresh'
holds "Argo CD must call an Ingress without a load balancer healthy" \
  '.charts["argo-cd"].values.configs.cm["resource.customizations.health.networking.k8s.io_Ingress"] | contains("Healthy")'
holds "Argo CD must build with ksops" '.charts["argo-cd"].values.configs.cm["kustomize.buildOptions"] == "--enable-alpha-plugins --enable-exec"'
holds "the repo server must have ksops, kustomize and the node's age key" '.charts["argo-cd"].values.repoServer
  | (.volumeMounts | map(.mountPath)) as $at | (.volumeMounts[] | select(.name == "sops-age-key").mountPath) as $key
  | any($at[]; . == "/usr/local/bin/ksops") and any($at[]; . == "/usr/local/bin/kustomize")
  and any(.env[]; .name == "SOPS_AGE_KEY_FILE" and (.value | startswith($key)))'
holds "cert-manager must install its CRDs" '.charts["cert-manager"].values.crds.enabled'

for pair in cilium:helm-cilium cert-manager:helm-cert-manager argo-cd:argocd; do
  ours=$(jq -r --arg c "${pair%%:*}" '.charts[$c].version' <<<"$k3s")
  theirs=$(sed -n 's/^  version *= "\(.*\)"$/\1/p' "$HOMELAB/${pair#*:}/main.tf")
  [ "$ours" = "$theirs" ] || fail "${pair%%:*} is $ours here and '$theirs' on the homelab"
done
ours=$(jq -r '[.charts["argo-cd"].values | .. | strings | select(startswith("viaductoss/ksops:"))] | unique | join(" ")' <<<"$k3s")
theirs=$(grep -oE 'viaductoss/ksops:[^ ]+' "$HOMELAB/argocd/values.yaml" | sort -u)
[ -n "$ours" ] && [ "$ours" = "$theirs" ] || fail "ksops is '$ours' here and '$theirs' on the homelab"
echo "PASS: scaleway cluster contract"
