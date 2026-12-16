# Scaleway: the chatbot's node

Production home of the chatbot (`peterstorm/chatbot`): one Bun/Hono process, its Redis, and a
managed PostgreSQL 16. Amsterdam (`nl-ams`), the closest Scaleway region to the Copenhagen tenants.

| Piece | Where | Defined in |
|-------|-------|------------|
| Instance `scaleway` (DEV1-M, 3 vCPU / 4 GB, 40 GB block volume) | `nl-ams-1` | `server.tf` |
| NixOS on it, Redis (AOF, `noeviction`, loopback) | the instance | `machines/scaleway`, flake `.#scaleway` |
| Managed PostgreSQL 16 (DB-DEV-S, encrypted, daily backups kept 14 days in another region) | `nl-ams`, private network only | `database.tf` |
| Private network the two share; flexible IP; security group (22, 80, 443, ICMP) | `nl-ams` | `network.tf` |

The database has no public endpoint. The chatbot reaches it over the private network at
`terraform output database_host` / `database_port` as user `chatbot`, database `chatbot`.

## Secrets

Nothing secret enters Terraform state (`tests/terraform-secrets-contract.sh`, run with
`TF_DIR=k8s/terraform-scaleway`):

- the API key is read with `ephemeral "sops_file"` into the provider configuration;
- both database passwords are read ephemerally into **write-only** `password_wo` attributes: sent to
  the API, never written to the plan or the state. Terraform cannot diff a write-only value, so after
  rotating one, bump `postgres_admin_password_version` / `postgres_chatbot_password_version`.

The files are in `secrets/hosts/scaleway/` (see `secrets/README.md`). `.sops.yaml` encrypts `scw`,
`age-key` and `postgres-admin` to the operator keys only; everything else there also to the node's
key (`&scaleway`), whose private half is `age-key.yaml`.

### The API key

An IAM application with one policy: **AllProductsFullAccess** scoped to the chatbot's project (not
the organisation). It cannot read IAM, so it cannot look up its own project: pass `project_id`.
Seal it, checked against the API first:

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
terraform plan  -var project_id=<uuid>
terraform apply -var project_id=<uuid>
```

Put the UUID in an untracked `terraform.tfvars` (`project_id = "..."`) to drop the flag.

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

Check:

```zsh
ssh peterstorm@$(terraform -chdir=k8s/terraform-scaleway output -raw server_ip)
systemctl status redis-chatbot
redis-cli -p 6379 config get appendonly        # yes
redis-cli -p 6379 config get maxmemory-policy  # noeviction
sudo cat /run/secrets/chatbot_postgres_password >/dev/null && echo decrypts
PGPASSWORD=$(sudo cat /run/secrets/chatbot_postgres_password) \
  psql "host=<database_host> port=<database_port> user=chatbot dbname=chatbot sslmode=require" -c 'select 1'
```

## Changing it later

The OS is the flake, not Terraform: `image` and `cloud_init` are ignored after creation.

```zsh
nixos-rebuild switch --flake .#scaleway \
  --target-host peterstorm@<ip> --build-host peterstorm@<ip> --use-remote-sudo
```

The root volume has `delete_on_termination = false`: destroying the server keeps the disk, so Redis's
AOF survives a mistaken `terraform destroy`; delete the volume by hand when you mean it.

## Not here yet

- The chatbot itself: its systemd service, the environment file (`SESSION_SECRET`, ... rendered by a
  sops-nix template), TLS in front (Caddy), and DNS.
- The chatbot repo's compliance drafts (ROPA, DPIA, DPA) name Hetzner as the hosting subprocessor;
  they change to Scaleway (Amsterdam, backups in a second EU region) with this move.
