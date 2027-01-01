# argocd-homelab Apps

Each subdirectory is auto-discovered by the root ApplicationSet and becomes an ArgoCD Application.
Namespace = directory name.

## Adding a new app

1. Create directory: `k8s/argocd-homelab/<app-name>/`
2. Add `kustomization.yaml` (or `Chart.yaml` for helm)
3. Add manifests
4. If secrets needed: add `secret-generator.yaml` + `secrets.enc.yaml` (ksops pattern)
5. Commit + push — ArgoCD auto-syncs

## Secrets (ksops pattern)

```bash
# Create plaintext secret
cat > secrets.enc.yaml << 'EOF'
apiVersion: v1
kind: Secret
metadata:
  name: my-secret
type: Opaque
stringData:
  key: value
EOF

# Encrypt
sops -e -i secrets.enc.yaml

# Reference in kustomization.yaml
# generators:
#   - secret-generator.yaml
```

## cert-manager DNS-01 token

The `cert-manager` app holds one thing: `Secret/cloudflare-dns01-token` (key `api-token`), the
credential the `letsencrypt-prod` ClusterIssuer uses to solve DNS-01 challenges. The chart and the
ClusterIssuer are Terraform's (`k8s/terraform-homelab/helm-cert-manager`, `cert-manager-issuer`);
Terraform references the Secret by name and never sees its value. A ClusterIssuer reads its secret
from cert-manager's own namespace, which is why this app's directory is `cert-manager`.

The token is a dedicated Cloudflare API token — `Zone / DNS / Edit` + `Zone / Zone / Read` on the
zone `peterstorm.io` only — and **not** the Terraform token, so a compromised cluster cannot touch
tunnels, Access policies or other zones. Plan: `docs/plans/2026-12-04-terraform-state-secrets.md`.

Seal or rotate it from the repo root, with no plaintext on disk. The file is encrypted to the homelab
key only (`.sops.yaml`), so your personal key cannot decrypt it; rotation is a re-seal from scratch,
no decrypt involved.

```bash
read -rs T && printf %s "$T" | scripts/seal-cloudflare-dns01-token.sh; unset T   # paste the token; nothing is echoed
```

`scripts/seal-cloudflare-dns01-token.sh` owns the whole sequence, so the rule is code and not a snippet
to re-type. A token's own policy cannot be read back, so it first proves the token's scope by
behaviour with `scripts/check-cloudflare-dns01-token.sh`: it must look up and edit DNS in `peterstorm.io`
and reach nothing else it can be probed for (no other zone, no Zero Trust, Tunnels or API tokens, no
rulesets, SSL or firewall; zone settings and Workers routes cannot be probed reliably, see the
script header). Only if that passes and sops succeeds is the sealed file written, and it replaces the
old one by rename, so a failed run leaves the previous secret intact. The zone and account ids are
read from the sops file under `secrets/hosts/homelab/` that holds `zone_id`, wherever that file is.
The file is encrypted to the homelab key only (`.sops.yaml`), so your personal key cannot decrypt it;
rotation is a re-seal from scratch, no decrypt involved.

The contracts are `tests/cloudflare-dns01-token-check-contract.sh` and
`tests/seal-cloudflare-dns01-token-contract.sh`; `tests/cloudflare-dns01-token-mutation.sh` reintroduces
each way the gates can fail open and requires the matching contract to go red.

Commit and push; ArgoCD syncs, and cert-manager reads the Secret at its next challenge.

## Apps

| App | Type | Secrets | Storage |
|-----|------|---------|---------|
| cert-manager | kustomize + ksops | DNS-01 API token (`peterstorm.io` DNS edit only) | none |
| cloudflared | kustomize + ksops | tunnel credentials | none |
| echo-server | kustomize | none | none |
| plex | kustomize | none | /var/data/configs/plex, /var/data/media |
| transmission | kustomize + ksops | openvpn credentials | /var/data/configs/transmission, /var/data/torrents, /var/data/media |
| sonarr | kustomize | none | /var/data/configs/sonarr, /var/data/media, /var/data/torrents |
| radarr | kustomize | none | /var/data/configs/radarr, /var/data/media, /var/data/torrents |
| prowlarr | kustomize | none | /var/data/configs/prowlarr |
| overseerr | kustomize | none | /var/data/configs/overseerr |
| chat-looks | kustomize + ksops | GHCR pull secret | none |
| monitoring | helm (Chart.yaml) | none | emptyDir (ephemeral) |

## Storage

All hostPath on `/var/data/`. Single-node cluster, no PV/PVC needed.

```
/var/data/
├── configs/{plex,sonarr,radarr,prowlarr,overseerr,transmission}/
├── media/{tv,movies}/
└── torrents/{complete,incomplete}/
```

Directories auto-created by `DirectoryOrCreate` in Deployment specs.
