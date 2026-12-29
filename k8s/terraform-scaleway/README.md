# Scaleway: the chatbot's node

Production home of the chatbot (`peterstorm/chatbot`): a single-node k3s cluster like the homelab
(Cilium, Argo CD), with the chatbot and its Redis as Argo CD apps, and a managed PostgreSQL 16.
Amsterdam (`nl-ams`), the closest Scaleway region to the Copenhagen tenants. About €51/month
excluding VAT at 2026-12 list prices (instance €31.27, database €12.38, IPv4 €3.65, disk €3.45).

| Piece | Where | Defined in |
|-------|-------|------------|
| Instance `scaleway` (DEV1-L, 4 vCPU / 8 GB x86_64, 40 GB block volume) | `nl-ams-1` | `server.tf` |
| NixOS, k3s (`roles/k3s`), Cilium and Argo CD (k3s-deployed charts) | the instance | `machines/scaleway`, flake `.#scaleway` |
| Public traffic: Cilium's ingress on ports 80 and 443 of the node, certificates by cert-manager (Let's Encrypt) | the cluster | `machines/scaleway/k3s.nix` |
| Apps: the chatbot (server, migrations, nightly knowledge update, ingress) and Redis (AOF, `noeviction`, chatbot namespace only) | the cluster | `k8s/argocd-scaleway/*` |
| Managed PostgreSQL 16 (DB-DEV-S, encrypted, daily snapshots kept 14 days in the same region) | `nl-ams`, private network only | `database.tf` |
| Off-region copy: a nightly `pg_dump`, encrypted to the operators, kept 14 to 28 days | `fr-par` bucket | `backup.tf`, `machines/scaleway/backup.nix`, `backup.json` |
| Email: the domain that may send (Transactional Email; 300 a month are free) | `fr-par` | `email.tf` |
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
security group is the only filter, open on 22, 80 and 443. The k3s API (6443) and the
kubelet are therefore unreachable from outside; reach the API through ssh.

### Who can log in

`machines/scaleway/authorized_keys.txt`, not the `authorized_keys.txt` the other hosts share. That one
trusts the homelab, which runs reclaw, a prompt-injectable agent, as the user who owns the homelab's ssh
key; the desktop trusts the same key. So neither may open this node, and you install and administer it
from the Mac or the phone (`tests/scaleway-authorized-keys-contract.sh`).

The Mac's key is made for this node alone: `~/.ssh/id_ed25519_scaleway`. ssh does not try a key of that name by
itself, so load it first; the install script and `nixos-rebuild` then use it too:

```zsh
ssh-keygen -p -f ~/.ssh/id_ed25519_scaleway   # once: give it a passphrase, so that no program can use it unasked
ssh-add -t 4h ~/.ssh/id_ed25519_scaleway      # per session; `ssh-add -d` with the same path unloads it
```

`Connection reset by peer` before any key is tried is not the node: the company VPN on the Mac does that
(seen 2026-12-28). Disconnect it.

Another computer gets a key of its own (`ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_scaleway`), and its public half
a line in that file. Do this before `terraform apply`: later changes need a `nixos-rebuild` from a device that can log in.

One path from the homelab remains: Argo CD deploys whatever is on `main` of this repository, so anyone
who can push there can run a workload here. Protect `main` (require a pull request) before launch.

## Backups

| Copy | Where | Survives |
|------|-------|----------|
| Automated snapshots, daily, 14 days | `nl-ams`, by Scaleway | a bad migration, a deleted instance |
| `pg-offsite-backup.timer`, nightly at 03:30 | `fr-par` bucket, versioned | the above, and losing Amsterdam |

Scaleway's snapshots never leave the instance's region (only the logical backups of local-storage
instances can), so the second copy is ours. The node encrypts it to the operators' age keys and cannot
read it back; its bucket key can only write. `terraform destroy` refuses to delete the database or the
bucket (`prevent_destroy`).

A failed run shows in `systemctl --failed` and `journalctl -u pg-offsite-backup`. **Nothing alerts on it
yet**: the homelab's Telegram alert uses reclaw's token, which does not belong on this node. The bucket
goes on deleting meanwhile: 28 days after the last good run no copy is left outside Amsterdam. So look
every week; this prints the last upload, which should be from last night:

```zsh
ssh peterstorm@<ip> journalctl -u pg-offsite-backup --grep uploaded -n 1 -o short-iso
```

Restore into a **new, empty database** with the rights and the extension of a first setup ("The
chatbot" below, step 2), never over the old one. Then repeat every erasure completed since
the dump, because it brings erased people back: `docs/runbooks/deploy.md` in `peterstorm/chatbot`,
"Rollback", lists them. On a machine with an operator's age key and a bucket key that can read (the
Terraform key can), download the dump and reach the database through an ssh tunnel to the node:

```zsh
ssh -N -L 5433:<database_host>:<database_port> peterstorm@<ip> &
age -d -i ~/.config/sops/age/keys.txt chatbot-<time>.dump.age > chatbot.dump
pg_restore --exit-on-error --no-owner --no-acl --no-comments \
  -d "host=localhost port=5433 user=chatbot dbname=<the new database>" chatbot.dump
```

`--no-comments`, because `chatbot` may not comment on an extension that `admin` created. `chatbot.dump` is
everyone's data in plaintext: keep it out of this public repository's checkout, and delete it afterwards.

Then move to the new database. Two places name it: `DATABASE_URL` in `scripts/seal-scaleway-chatbot.sh`,
and `PGDATABASE` in `machines/scaleway/backup.nix`. Change both (their contract tests name it too), seal
again, get it on `main` and rebuild the node. Forget the second and the nightly job goes on dumping the old
database, and reports success.

`tests/scaleway-backup-check.nix` (`nix build .#checks.x86_64-linux.scaleway-backup`) runs the dump
against a real PostgreSQL and S3 server and restores it.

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

### The backup key

A second IAM application, with one policy: **ObjectStorageObjectsWrite** on the chatbot's project. The
node holds this key, so it must not be able to read or delete dumps; the seal script tries both and
refuses the key if either works. It also seals the database's address and CA, so run it **after**
`terraform apply`:

```zsh
read -r 'A?Access key: ' && read -rs 'S?Secret key: ' && echo \
  && printf '%s\n%s\n' "$A" "$S" | scripts/seal-scaleway-backup.sh
unset A S
git add secrets/hosts/scaleway/backup.yaml && git commit
```

### The chatbot's secrets

One sealed file, `k8s/argocd-scaleway/chatbot/secrets.enc.yaml`, holds the API keys, the database URL
and CA, the token that pulls the image, and four secrets the script generates itself. Run it after
`terraform apply` and after the image is published, because it tries each key first:

- **Claude API key**;
- **Scaleway email key**: the secret key of a third IAM application, with one policy,
  **TransactionalEmailEmailApiCreate** on the chatbot's project. The server holds it, so it can send and not read what
  was sent. The script stores the project's ID beside it. Before there is one, `00000000-0000-0000-0000-000000000000`: the server
  starts, but every email fails, alerts and the confirmations of privacy requests included. Not for real visitors;
- **GitHub token**, a classic one with `read:packages` and nothing else (ghcr.io takes no other kind);
- **email address for alerts**: who hears that something is wrong on the server. Sealed too, because this
  repository is public.

```zsh
read -rs 'C?Claude API key: ' && echo && read -rs 'E?Scaleway email key (its secret key): ' && echo \
  && read -rs 'G?GitHub token (classic, read:packages only): ' && echo \
  && read -r 'A?Email address for alerts: ' \
  && printf '%s\n%s\n%s\n%s\n' "$C" "$E" "$G" "$A" | scripts/seal-scaleway-chatbot.sh
unset C E G A
```

Run it again to change a key, and press Enter for those that stay; the server rolls when the file is on `main` (a new GitHub token rolls
nothing). It keeps the four generated secrets. It refuses when it cannot read them, and when git knows the
file but the checkout lacks it: a new `APP_ENCRYPTION_KEY` would make the customers'
stored API keys unreadable. The database dumps do not contain them either, so **this file in git is their
only copy**. Pinned by `tests/seal-scaleway-chatbot-contract.sh`, which also builds the manifests.

### Email

Scaleway sends the chatbot's email from Paris (chatbot ADR-0093). `terraform apply` adds the domain, which is only
allowed to send once its DNS records are there:

```zsh
terraform -chdir=k8s/terraform-scaleway output email_domain
```

Make them at Cloudflare, **DNS only**: the TXT record `dkim`, and `dmarc` unless the domain has one. For `spf`, add the include to
the SPF record that is there, before its `~all`: two SPF records on one name are as good as none. Scaleway looks again by
itself, for up to two days. `terraform apply -refresh-only` shows the new `status`; `checked` means that it may send.

Then make the email key and seal it (above), deploy an image with the chatbot's ADR-0093 (older ones send through Resend), and
after the server has rolled: `kubectl -n chatbot exec deployment/chatbot -- bun run alert:test`.

What was sent, and whether it arrived, is in Scaleway's console. It keeps every recipient and subject for as long as the domain is
there, and deletes no single one.

## Bring it up

Terraform 1.11+ (write-only attributes). State is local and untracked, like the homelab stack's.

```zsh
cd k8s/terraform-scaleway
terraform init
terraform plan
terraform apply
```

The instance boots a stock Ubuntu image. It takes root's keys from the Scaleway project, where Terraform
registers those of `machines/scaleway/authorized_keys.txt`; the image overwrites any that cloud-init puts
there. A new key therefore needs `terraform apply` and a reboot, until NixOS is installed. Seal the backup key (above), then, from the repo root, with `machines/scaleway` and the
sealed file committed (nix reads the committed tree):

```zsh
scripts/install-scaleway-node.sh          # target: terraform output server_ip
```

It refuses unless the target is reachable, is not an installed node, has exactly one disk and it is the
one `machines/scaleway/disks.nix` formats, the sealed age identity matches `&scaleway`, and the backup
secret is committed. Then
nixos-anywhere kexecs into an installer, partitions with disko, builds `.#scaleway` on the node
(`--build-on remote`: it is x86_64-linux, the Mac is not) and places the age identity at
`/var/lib/sops-nix/keys.txt`. **It erases the disk**, and has no override for an installed node. To
reinstall, replace the server, which keeps the old disk (and its bill) until you delete it:
`terraform apply -replace=scaleway_instance_server.chatbot`, then this script. Pinned by
`tests/install-scaleway-node-contract.sh`.

On first boot k3s installs Cilium (as a bootstrap chart, on the host network: there is no pod
network before it), then Argo CD, then the root ApplicationSet, which deploys every directory of
`k8s/argocd-scaleway` from `main` on GitHub. Only what is on `main` is deployed. The
first sync can take three minutes: the ApplicationSet controller tries before the repo server is up, or before
Argo CD has made its project `default`, then waits that long to retry.

Check:

```zsh
ssh peterstorm@$(terraform -chdir=k8s/terraform-scaleway output -raw server_ip)
kubectl get nodes -o wide                       # Ready, INTERNAL-IP 172.16.32.10
kubectl -n kube-system get pods -l k8s-app=cilium
kubectl -n argocd get applications              # redis: Synced, Healthy
kubectl -n redis exec redis-0 -- redis-cli config get maxmemory-policy   # noeviction
```

The database, from your machine through the ssh tunnel above (psql 15 or later). `verify-full` is what the
server does too; `sslmode=require` would also accept a certificate for another host:

```zsh
terraform -chdir=k8s/terraform-scaleway output -raw database_ca > database-ca.crt
PGPASSWORD=$(sops -d --extract '["chatbot_password"]' secrets/hosts/scaleway/postgres.yaml) \
  psql "host=<database_host> hostaddr=127.0.0.1 port=5433 user=chatbot dbname=chatbot sslmode=verify-full sslrootcert=database-ca.crt" -c 'select 1'
```

Run the backup once and see the object arrive: `sudo systemctl start pg-offsite-backup`, then
`journalctl -u pg-offsite-backup -n 3` ends in `uploaded chatbot-...dump.age`.

Argo CD's UI, without an ingress:

```zsh
ssh -L 8080:localhost:8080 peterstorm@<ip> kubectl -n argocd port-forward svc/argo-cd-argocd-server 8080:80
# http://localhost:8080, user admin:
ssh peterstorm@<ip> kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d
```

### The chatbot

Before this, Argo CD shows `chatbot` with a comparison error and deploys nothing of it.

1. **Publish the image** and note its digest: `docs/runbooks/deploy.md` in `peterstorm/chatbot`, step 3.
   Build it from a `main` with ADR-0093 (Scaleway sends the email): an older one stops without `RESEND_API_KEY`, which
   the script above does not ask for.
2. **Give the database user its rights.** `ALL` on a database does not include creating tables. Through the
   ssh tunnel, as `chatbot`: `SELECT has_schema_privilege('public', 'CREATE')`. If that is false, as
   `admin` on the `chatbot` database: `GRANT USAGE, CREATE ON SCHEMA public TO chatbot`. If `chatbot`
   may not create the extension `pg_trgm`, the migrations stop at 030: `CREATE EXTENSION pg_trgm` as `admin`.
3. **Point DNS at the node:** an `A` record for the hostname to `terraform output server_ip`,
   **not proxied**. Without it no certificate is issued. The hostname is in `settings.env` and in
   `ingress.yaml`; `tests/seal-scaleway-chatbot-contract.sh` holds them equal.
4. **Read `k8s/argocd-scaleway/chatbot/settings.env`**: the hostname, the sender, the sites that may show a
   widget, the model and the daily spending limits. Set a monthly spend limit in the Claude Console too.
5. **Seal the secrets** (above), set the digest in `kustomization.yaml`, commit both and get them on `main`.

```zsh
kubectl -n argocd get applications                       # chatbot: Synced, Healthy
kubectl -n chatbot get pods,certificate                  # migrate Completed, server 1/1, certificate True
kubectl -n chatbot logs job/chatbot-migrate --tail 20
curl -i https://<hostname>/health                        # 200
```

Then the runbook's "Verify". A later release is a new digest, and its own checklist is that runbook.

**Its knowledge follows the website.** `k8s/argocd-scaleway/chatbot/knowledge-dotslash.yaml` makes the entries that the
chatbot `dotslash` has from `https://dotslash.dev/knowledge.json` equal to that file, every night at 04:17.
Entries that a person wrote in the admin panel are never touched. **Nothing alerts on a failed run**: the next night tries
again. After a first success, Argo CD shows the app as `Degraded` from a failed run until the next good one, although the
server is fine and releases go on. If no run ever succeeded it says `Healthy`, so look at the first one.

**After a deploy of the website**, run it by hand once the new version is live, or visitors get the old texts until the
next morning. Run too early it reads the old texts and still succeeds:

```zsh
kubectl -n chatbot get cronjob,jobs
kubectl -n chatbot create job --from=cronjob/chatbot-knowledge-dotslash knowledge-now
kubectl -n chatbot wait --for=jsonpath='{.status.conditions}' --timeout=6m job/knowledge-now
kubectl -n chatbot logs job/knowledge-now
```

The first line also shows how the last ones went. The third waits until the run has succeeded or failed. After reading the log:
`kubectl -n chatbot delete job knowledge-now`.

What its messages mean, and what to do before the file moves, is in the chatbot's `docs/runbooks/onboard-tenant.md`.
Another customer with such a file gets a manifest like this one, named `chatbot-knowledge-<their chatbot>`, with their
chatbot and address in it, and listed under `resources` in `kustomization.yaml`: one that is not listed is never
deployed. The network rules are there already, and the two contract tests check every such job.

**What it may connect to** is in `k8s/argocd-scaleway/chatbot/networkpolicy.yaml`: for the server the database, Redis,
and the public internet on ports 80 and 443. A customer's calendar or Azure endpoint on another port does not work, and
neither does a new service in the cluster, until a rule there allows it. The log then says that the connection
timed out. `tests/scaleway-chatbot-egress-contract.sh` holds the rules to the workloads they are for.

**Try a change before it goes to `main`** with `tests/scaleway-trial/run.sh`: this node in a local VM, with the
real image and stand-ins for the database, Let's Encrypt and GitHub. Its header lists the steps: from nothing to
a page over HTTPS, what each pod can reach, a rollout without a failed request, another version of the chatbot
(newer, or older for a rollback), and a reboot.

What a failure looks like, each but the knowledge update tried in a local VM of this node, last on 2026-12-27:

| What fails | What happens |
|---|---|
| A migration | The old server keeps answering. The migrations before the failed one stay applied, and unless one of them extended the list of audit events (the runbook's "Rollback"), the old server can restart. Argo CD retries five times, each time with the newest commit |
| A setting or key the server refuses, or a version that cannot start | The new pod restarts with the reason in its log, the old one keeps answering. The next commit replaces it |
| The knowledge update: website down, or a file it refuses | Nothing changes, the chatbot goes on with the old texts. How it shows is under "Its knowledge follows the website" above |
| The knowledge update: an entry of the website has the title of another entry | Everything else is saved. The log names the entry as `NOT SAVED`, and every run fails until one of the two gets another title |
| The node reboots | The site is back after about two and a half minutes. The server restarts a few times until Redis answers |

After five failed retries Argo CD waits for the next commit; an empty one will do
(`git commit --allow-empty`).

## Changing it later

The OS is the flake, not Terraform: `image` is ignored after creation.

```zsh
nixos-rebuild switch --flake .#scaleway \
  --target-host peterstorm@<ip> --build-host peterstorm@<ip> --use-remote-sudo
```

Cilium, cert-manager and Argo CD versions are in `machines/scaleway/k3s.nix` (chart version + hash), kept in step
with the homelab's `k8s/terraform-homelab/helm-cilium`, `helm-cert-manager` and `argocd`. Apps change through git.
`tests/scaleway-cluster-contract.sh` compares the versions, and pins what the ingress depends on.

Every change to the chatbot's settings or keys leaves the previous ones in the cluster, so that the old
server can restart until the new one is up. Now and then, once the new one runs, delete those that
nothing names any more:

```zsh
kubectl -n chatbot get deploy chatbot -o yaml | grep -oE 'chatbot-(env|settings|database-ca)-[a-z0-9]+' | sort -u   # keep
kubectl -n chatbot get secrets,configmaps -o name | grep -E 'chatbot-(env|settings|database-ca)-'                  # all
```

The database's address and CA are sealed twice, for the chatbot and for the nightly dump. After a change to
either, run both `scripts/seal-scaleway-chatbot.sh` and `scripts/seal-scaleway-backup.sh` again, get the
files on `main` and rebuild the node.

The root volume has `delete_on_termination = false`: destroying the server keeps the disk, so
Redis's volume survives a mistaken `terraform destroy`; delete the volume by hand when you mean it.

## Not here yet

- The DNS record, made by hand.
