# Scaleway: the chatbot's node

Production home of the chatbot (`peterstorm/chatbot`): a single-node k3s cluster like the homelab
(Cilium, Argo CD), with the chatbot and its Redis as Argo CD apps, and a managed PostgreSQL 16.
Amsterdam (`nl-ams`), the closest Scaleway region to the Copenhagen tenants. About €51/month
excluding VAT at 2026-12 list prices (instance €31.27, database €12.38, IPv4 €3.65, disk €3.45).

| Piece | Where | Defined in |
|-------|-------|------------|
| Instance `scaleway` (DEV1-L, 4 vCPU / 8 GB x86_64, 40 GB block volume) | `nl-ams-1` | `server.tf` |
| NixOS, k3s (`roles/k3s`), Cilium and Argo CD (k3s-deployed charts) | the instance | `machines/scaleway`, flake `.#scaleway` |
| Apps: Redis (AOF, `noeviction`, chatbot namespace only), later the chatbot | the cluster | `k8s/argocd-scaleway/*` |
| Managed PostgreSQL 16 (DB-DEV-S, encrypted, daily backups kept 14 days in another region) | `nl-ams`, private network only | `database.tf` |
| Private network `172.16.32.0/24`, node at `172.16.32.10` (reserved); flexible IP; security group (22, 80, 443, ICMP) | `nl-ams` | `network.tf`, `machines/scaleway/network.json` |

The database has no public endpoint. The chatbot reaches it over the private network at
`terraform output database_host` / `database_port` as user `chatbot`, database `chatbot`.

### Why the node address is reserved

k3s's `--node-ip` / `--advertise-address` and Cilium's `k8sServiceHost` must be one fixed address
known when NixOS is evaluated, before `apply` has created any IP. So the private subnet and the
node's address are chosen up front in `machines/scaleway/network.json`, which both Terraform
(`scaleway_ipam_ip` + `scaleway_instance_private_nic`) and NixOS read. Change them there only.

### The firewall

NixOS's firewall is off: it breaks Cilium's datapath (`roles/k3s`, as on the homelab). Scaleway's
security group is the only filter, open on 22, 80 and 443. The k3s API (6443), the kubelet and
Hubble are therefore unreachable from outside; reach the API through ssh.

## Secrets

Nothing secret enters Terraform state (`tests/terraform-secrets-contract.sh`, run with
`TF_DIR=k8s/terraform-scaleway`):

- the API key is read with `ephemeral "sops_file"` into the provider configuration;
- both database passwords are read ephemerally into **write-only** `password_wo` attributes: sent to
  the API, never written to the plan or the state. Terraform cannot diff a write-only value, so after
  rotating one, bump `postgres_admin_password_version` / `postgres_chatbot_password_version`.

The files are in `secrets/hosts/scaleway/` (see `secrets/README.md`). `.sops.yaml` encrypts `scw`,
`age-key` and `postgres-admin` to the operator keys only; everything else there also to the node's
key (`&scaleway`), whose private half is `age-key.yaml`. App secrets in the cluster are ksops files,
`k8s/argocd-scaleway/**/*.enc.yaml`, encrypted to the operators and `&scaleway`; `roles/k3s` copies
the node's key into the `argocd` namespace so Argo CD can decrypt them.

### The API key

An IAM application with one policy: **AllProductsFullAccess** scoped to the chatbot's project (not
the organisation). It cannot read IAM, so it cannot look up its own project: the seal script stores
the project ID beside the key (`project_id` in `scw.yaml`), after checking the key can see it, and
the provider reads all three from there. Seal it:

```zsh
read -r 'P?Project ID: ' && read -r 'A?Access key: ' && read -rs 'S?Secret key: ' && echo \
  && printf '%s\n%s\n' "$A" "$S" | SCW_PROJECT_ID="$P" scripts/seal-scaleway-key.sh
unset A S P
```

## Bring it up

Terraform 1.11+ (write-only attributes). State is local and untracked, like the homelab stack's.

```zsh
cd k8s/terraform-scaleway
terraform init
terraform plan
terraform apply
```

The instance boots a stock Ubuntu image with your `authorized_keys.txt` for root (cloud-init). Then,
from the repo root, with `machines/scaleway` committed (nix reads the committed tree):

```zsh
scripts/install-scaleway-node.sh          # target: terraform output server_ip
```

It refuses unless the target is reachable, is not already NixOS, has exactly one disk and it is the
one `machines/scaleway/disks.nix` formats, and the sealed age identity matches `&scaleway`. Then
nixos-anywhere kexecs into an installer, partitions with disko, builds `.#scaleway` on the node
(`--build-on remote`: it is x86_64-linux, the Mac is not) and places the age identity at
`/var/lib/sops-nix/keys.txt`. **It erases the disk.** `FORCE_REINSTALL=1` is the only way past an
installed node. Pinned by `tests/install-scaleway-node-contract.sh`.

On first boot k3s installs Cilium (as a bootstrap chart, on the host network: there is no pod
network before it), then Argo CD, then the root ApplicationSet, which deploys every directory of
`k8s/argocd-scaleway` from `main` on GitHub. The apps appear once this branch is merged.

Check:

```zsh
ssh peterstorm@$(terraform -chdir=k8s/terraform-scaleway output -raw server_ip)
kubectl get nodes -o wide                       # Ready, INTERNAL-IP 172.16.32.10
kubectl -n kube-system get pods -l k8s-app=cilium
kubectl -n argocd get applications              # redis: Synced, Healthy
kubectl -n redis exec redis-0 -- redis-cli config get maxmemory-policy   # noeviction
PGPASSWORD=$(sops -d --extract '["chatbot_password"]' secrets/hosts/scaleway/postgres.yaml) \
  psql "host=<database_host> port=<database_port> user=chatbot dbname=chatbot sslmode=require" -c 'select 1'
```

(the `psql` line from your machine through an ssh tunnel, or on the node with the password pasted.)

Argo CD's UI, without an ingress:

```zsh
ssh -L 8080:localhost:8080 peterstorm@<ip> kubectl -n argocd port-forward svc/argocd-server 8080:80
# http://localhost:8080, user admin:
ssh peterstorm@<ip> kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d
```

## Changing it later

The OS is the flake, not Terraform: `image` and `cloud_init` are ignored after creation.

```zsh
nixos-rebuild switch --flake .#scaleway \
  --target-host peterstorm@<ip> --build-host peterstorm@<ip> --use-remote-sudo
```

Cilium and Argo CD versions are in `machines/scaleway/k3s.nix` (chart version + hash), kept in step
with the homelab's `k8s/terraform-homelab/helm-cilium` and `argocd`. Apps change through git.

The root volume has `delete_on_termination = false`: destroying the server keeps the disk, so
Redis's volume survives a mistaken `terraform destroy`; delete the volume by hand when you mean it.

## Not here yet

- The chatbot itself: its image, `k8s/argocd-scaleway/chatbot` (Deployment, its ksops secrets:
  the database password from `postgres.yaml`, `SESSION_SECRET`, ...), and getting traffic in: TLS
  on 80/443 (Cilium ingress or Gateway with cert-manager) and DNS.
- The chatbot repo's compliance drafts (ROPA, DPIA, DPA) name Hetzner as the hosting subprocessor;
  they change to Scaleway (Amsterdam, backups in a second EU region) with this move. Its ADR-0012
  (K3s on one VPS) now has its production target.
