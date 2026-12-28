# Handover: the chatbot on Scaleway (2026-12-16)

Moving the chatbot (`peterstorm/chatbot`) off Hetzner to Scaleway Amsterdam. This branch
(`feat/scaleway-node`) holds everything built so far.

**State on 2026-12-28:** `terraform apply` has run, from Peter's work Mac, which holds the only
`terraform.tfstate`. The server runs Scaleway's Ubuntu and lets the Mac in; it reaches the database, whose
certificate names its private address. Next: seal the backup key, then install NixOS (step 3 of
"Bring-up sequence").

**Reviewed 2026-12-23** before spending anything. The node was built and booted for the first time (a
local 8 GB VM): k3s, Cilium, Argo CD and Redis come up in about 1.7 GB and survive a reboot. The review
also found things that were wrong; they are fixed on this branch and listed under "Review of 2026-12-23".

The detailed operator doc is `k8s/terraform-scaleway/README.md`; this file is the state and the
road ahead.

## Decisions made (with why)

| Decision | Why |
|---|---|
| Scaleway, `nl-ams` (Amsterdam) | EU company and data centre for an EU-hosting pitch to Copenhagen SMBs; closest region |
| DEV1-L (4 vCPU / 8 GB, x86_64), €31.27/mo | k3s + Cilium + Argo CD (~0.8 GiB requested) + Redis (1 GB cap) + chatbot + nix builds. Cheaper 8 GB BASIC2 types are **arm64**, which this flake's hosts and the chatbot image do not target |
| **Managed PostgreSQL** (DB-DEV-S), €12.38/mo | Only ~€10.55/mo more than CloudNativePG in-cluster; buys a database that survives the node, Scaleway-run daily snapshots (14 days, **same region**; the off-region copy is our nightly dump), and a simpler DPIA |
| k3s + Cilium + Argo CD, like the homelab | ADR-0012 in the chatbot repo picks K3s; same tooling as the homelab |
| Cluster bootstrap by k3s auto-deployed charts (`machines/scaleway/k3s.nix`), not Terraform | No state to keep, 6443 stays closed, a reinstall is one command. Deviation from the homelab, documented in the file |
| Redis in-cluster as an Argo CD app | Everything deploys through git |
| **Traffic: DNS-only record + TLS on the node (option 2), not a Cloudflare Tunnel** — *confirmed 2026-12-25* | A tunnel/proxy makes Cloudflare (US) decrypt every chat message, a second US subprocessor beside Anthropic. Cloudflare's EU-only decryption (Regional Services) is an Enterprise add-on, and the tunnel connector itself has no EU region |
| reclaw stays on the homelab | A prompt-injectable agent beside customer data and the ksops key is a security and DPIA problem; it also needs the vault, Claude OAuth, and memory the chatbot needs. If moved off the homelab: its own small instance |

Cost at 2026-12 list prices: **≈ €50.75/month excl. VAT** (instance 31.27, DB node 9.93, DB mgmt
1.46, DB storage 0.99, IPv4 3.65, 40 GB disk 3.45). Prices came from Scaleway's public catalog API
(`/product-catalog/v2alpha1/public-catalog/products`); a price is `units + nanos/1e9`.

## Review of 2026-12-23: what changed

- **Backups never left Amsterdam.** On block storage Scaleway's automated backups are snapshots, which
  stay in the instance's region; `backup_same_region = false` did nothing. Added a nightly `pg_dump`,
  encrypted to the operators' age keys, to a `fr-par` bucket (`backup.tf`, `machines/scaleway/backup.nix`),
  tested end to end by `tests/scaleway-backup-check.nix`.
- **The homelab's ssh key opened the node**, and reclaw runs as that key's owner: the very thing the
  reclaw decision above rules out. The node has its own key list now, the Mac and the phone only.
- **Nothing stopped `terraform destroy` from deleting the database.** `prevent_destroy` on the instance,
  the database and the backup bucket.
- `FORCE_REINSTALL=1` could never work (an installed node refuses root). It is gone; reinstall by
  replacing the server, which keeps the old disk.
- `system.stateVersion` is 27.05, the release a first install now gets. The install contract runs on
  Linux too (it read GNU `stat` wrongly).
- The chatbot's production TLS defaults do not match this Redis and database: `settings.env` turns TLS off
  for Redis and names the database's CA.

Still open from the review:

- `terraform plan` has not run since these changes: the homelab's age key cannot decrypt
  `secrets/hosts/scaleway`. Run it on the Mac. It is also the first check that `DB-DEV-S` accepts
  `sbs_5k`, which Scaleway's docs do not settle (`scw rdb node-type list region=nl-ams` does).
- **Protect `main`** (require a pull request). Argo CD deploys whatever is pushed there, so a push from
  the homelab still reaches this cluster.
- Nothing alerts when the nightly dump fails (`k8s/terraform-scaleway/README.md`, Backups).

## Done (on this branch, verified)

- **Terraform** `k8s/terraform-scaleway`: private network `172.16.32.0/24`, node reserved at
  `172.16.32.10` (`machines/scaleway/network.json`, read by Terraform and NixOS), flexible IP,
  security group (22/80/443/ICMP only), DEV1-L on a 40 GB SBS volume kept on destroy, managed PG 16
  with a non-admin `chatbot` user, and the backup bucket. `terraform plan` was **10 to add** on 2026-12-16;
  expect 11 with the bucket. No secret in plan or state
  (ephemeral sops reads, write-only `password_wo`; checked on a saved plan).
- **NixOS** `.#scaleway` (`machines/scaleway`): disko (BIOS+UEFI), k3s via the now-shared
  `roles/k3s` (`dotfiles.k3s.nodeAddress`; the homelab's system derivation is unchanged), Cilium
  1.19.8 and Argo CD 10.10.5 pinned by hash, slimmed (no Hubble, no dex, no notifications) with memory
  requests/limits, root ApplicationSet over `k8s/argocd-scaleway/*`. Both charts render
  with `helm template` and pass kubeconform. Built and booted in a VM on 2026-12-23.
- **Apps** `k8s/argocd-scaleway/redis`: Redis 7.4.12, AOF, `noeviction`, 1gb under a 1.5Gi limit,
  local-path volume, non-root, NetworkPolicy admitting only the `chatbot` namespace.
- **Install** `scripts/install-scaleway-node.sh`: nixos-anywhere 1.14.0, refuses unless the target is
  reachable, not an installed node, has exactly the disk `disks.nix` formats, the sealed age key is
  `&scaleway`, and the backup secret is committed. Contract test (15 runs).
- **Secrets** `secrets/hosts/scaleway/`: `scw.yaml` (API key + project ID, checked against the API),
  `age-key.yaml` (node identity), `postgres-admin.yaml`, `postgres.yaml`. `backup.yaml` is sealed after
  `apply` (`scripts/seal-scaleway-backup.sh`). `.sops.yaml` rules for
  them and for `k8s/argocd-scaleway/**/*.enc.yaml` (operators + `&scaleway`).
- **Flake fix**: host configs only under `x86_64-linux`; from the Mac every host used to evaluate
  with darwin packages (homelab included).
- Tests: `tests/{install-scaleway-node,seal-scaleway-key,seal-scaleway-backup,scaleway-authorized-keys}-contract.sh`,
  `nix build .#checks.x86_64-linux.scaleway-backup`,
  `TF_DIR=k8s/terraform-scaleway sh tests/terraform-secrets-contract.sh` (new check 7: no plain
  `password =`), `tests/terraform-secrets-mutation.sh` (41 mutants killed).

## The chatbot side (written and tried 2026-12-25, nothing live)

The image is built from `main` of `peterstorm/chatbot` (not published: GitHub Actions starts no job in that
repo, failed payment or spending limit; its `docs/runbooks/deploy.md` says how to publish by hand). The
manifests are `k8s/argocd-scaleway/chatbot`, the secrets come from `scripts/seal-scaleway-chatbot.sh`,
the ingress controller and cert-manager are in `machines/scaleway/k3s.nix`. How to bring it up is in
`k8s/terraform-scaleway/README.md`, "The chatbot".

All of it ran in a local VM of this node, with the real image, against a stand-in PostgreSQL 16 with a
private CA, a stand-in for Let's Encrypt and a local git server: sealed secrets to a page over HTTPS with
an issued certificate. What the trial changed:

- **Cilium takes ports 80 and 443 as node ports.** Its host-network mode has one port for HTTP and HTTPS
  together. The node-port range starts at 80 for this, on this node only.
- **`force-https` is off on the ingress.** With it, Let's Encrypt's check was redirected to an HTTPS that
  has no certificate yet, and none was ever issued. The server redirects by itself.
- **Nothing is in a wave after the server.** While a sync waits for a server that cannot start, Argo CD
  ignores the push that fixes it.
- **Retries take the newest commit** (`retry.refresh`). Otherwise a fix for a failed migration waits more
  than four minutes; now it took 12 seconds.
- **The previous settings and keys stay in the cluster** (`Prune=false`). Argo CD deleted them before the new
  server was up, and then the old one could not restart.
- **An Ingress counts as healthy** in Argo CD without a load balancer address, which it never gets here.
- The visitor's address reaches the server and cannot be forged, and a stream may be silent for 80 seconds.
- `age-keygen` now makes post-quantum keys by default, and ksops could not decrypt with the one tried. The
  node's key in `.sops.yaml` is a classic one. Should you replace it: `age-keygen -pq=false`.

Rehearsed again on 2026-12-26 with the chatbot's `main` of that day (`8bd17583`), now by a script that is kept,
`tests/scaleway-trial/run.sh`. All 62 migrations, the certificate, the widget, the admin panel, a rollout without a
failed request, and a reboot. New in it: **the chatbot can only connect to what it needs** (`networkpolicy.yaml`).
What that showed:

- **A rollout failed about 2% of the requests during it, with 503.** The server was gone before the ingress
  knew that it was going. It now waits five seconds before it stops (`deployment.yaml`): 4,909 requests over
  six rollouts, none failed. The rehearsal of 2026-12-25 had missed it by sending too few.
- Cilium's proxy on the node's own address accepts a connection from every pod, whatever the policy says, and
  then refuses the request with 403. A port scan shows 443 as open there; a request does not get through.
- Argo CD's server is called `argo-cd-argocd-server`. The README had another name.
- On a busy machine the VM needs up to twenty minutes for the first start: it pulls every image.

Still to check on the real instance:

- that the database certificate names the private address. The server verifies it; if it does not match,
  connect by a name it does carry, or have the app verify against that name. Do not turn verification off;
- whether `chatbot` may create tables, and the extension `pg_trgm` (README, "The chatbot", step 2).

Confirmed by Peter on 2026-12-25 (each a line or two in `settings.env` and `ingress.yaml`):

1. the hostname `chat.dotslash.dev`;
2. a DNS-only record with TLS on the node, not the Cloudflare tunnel;
3. the model `claude-haiku-5-5` and the sender `noreply@dotslash.dev`;
4. at most 1 US dollar per day, for now. The rest of the limits in `settings.env` follow from it;
5. the chatbot's server serves the widget script itself, at `/widget/chatbot.js`.

Everything the image must contain for this is on the chatbot's `main` since 2026-12-26.

The server's limits work on its own count of the cost. Set a monthly spend limit in the Claude Console too:
it also holds if that count is wrong or the key leaks.

`/admin` needs no lock of its own: the customers' own admins log in there, each tied to one chatbot.
There is no platform-wide admin; operator work is scripts run in the pod.

## Bring-up sequence

1. Merge this PR (Argo CD deploys from `main`).
2. `cd k8s/terraform-scaleway && terraform init && terraform plan && terraform apply`: **starts billing**.
3. Create the backup key, then `scripts/seal-scaleway-backup.sh` (reads the database's address and CA
   from Terraform); commit and push `secrets/hosts/scaleway/backup.yaml`.
4. `scripts/install-scaleway-node.sh`: **erases the new server's disk**, installs NixOS.
5. The checks in `k8s/terraform-scaleway/README.md` ("Check"), then its section "The chatbot".

## Continuing on another computer: what you need

- **A sops age key**: `peterstorm` or `hansen142` (`.sops.yaml` recipients). Without one nothing in
  `secrets/hosts/scaleway` decrypts. The node's own key is sealed in `age-key.yaml`.
- **Terraform ≥ 1.11** (write-only attributes). nixpkgs' `terraform` is unfree and built from source
  (it timed out after 10 min on the work Mac); download the release from releases.hashicorp.com and
  check its SHA256SUMS, or use OpenTofu ≥ 1.11 (note: the lock file pins `registry.terraform.io`
  providers for `darwin_arm64` and `linux_amd64`).
- **nix** with flakes. On a Mac, `.#nixosConfigurations.<host>` now resolves to the x86_64 hosts.
  Building `.#scaleway` needs Linux; `install-scaleway-node.sh` builds on the target
  (`--build-on remote`).
- **gh**: the repos are under the `peterstorm` account. On the work Mac the default `gh` token is
  `peterstorm-oi-flex`, which cannot see private personal repos: use
  `GH_TOKEN=$(gh auth token --user peterstorm)`.
- Terraform state is local and untracked: whoever runs `apply` owns `terraform.tfstate`; copy it if
  you switch machines after applying.

## Gotchas met on the way

- zsh treats a pasted `<placeholder>` as a redirection: the seal script's usage prompts for values
  instead (the first seal attempt failed on `SCW_PROJECT_ID=<your-project-uuid>`).
- `read -rs` prompts show nothing while typing: it looks hung, it is waiting.
- The API key is project-scoped and cannot read IAM, so it cannot look up its own project: the
  project ID is sealed beside it.
- Scaleway's instance products API returns `0` prices; use the public catalog API.
