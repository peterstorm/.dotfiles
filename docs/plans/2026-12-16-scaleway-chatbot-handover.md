# Handover: the chatbot on Scaleway (2026-12-16)

Moving the chatbot (`peterstorm/chatbot`) off Hetzner to Scaleway Amsterdam. This branch
(`feat/scaleway-node`) holds everything built so far. **Nothing exists on Scaleway yet**: no
`terraform apply` has run (verified 2026-12-16: 0 servers, 0 databases, 0 IPs in the project).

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
| **Traffic: DNS-only record + TLS on the node (option 2), not a Cloudflare Tunnel** — *recommended, not yet confirmed by Peter* | A tunnel/proxy makes Cloudflare (US) decrypt every chat message, a second US subprocessor beside Anthropic. Cloudflare's EU-only decryption (Regional Services) is an Enterprise add-on, and the tunnel connector itself has no EU region |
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
- The chatbot's production TLS defaults do not match this Redis and database: step 2 below.

Still open from the review:

- `terraform plan` has not run since these changes: the homelab's age key cannot decrypt
  `secrets/hosts/scaleway`. Run it on the Mac. It is also the first check that `DB-DEV-S` accepts
  `sbs_5k`, which Scaleway's docs do not settle (`scw rdb node-type list region=nl-ams` does).
- **Protect `main`** (require a pull request). Argo CD deploys whatever is pushed there, so a push from
  the homelab still reaches this cluster.
- Nothing alerts when the nightly dump fails (`k8s/terraform-scaleway/README.md`, Backups).
- Chatbot PR #70 says the data is in `fr-par` (Paris). It is in `nl-ams`, with encrypted dumps in
  `fr-par`: correct it before merging.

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

## Next: the chatbot side (image written, not published)

Open questions for Peter first:

1. **Hostname** for the API/widget, e.g. `chat.dotslash.dev` (the `dotslash` zone is on Cloudflare,
   id in `secrets/hosts/homelab/cloudflare-ids.yaml`).
2. **Confirm option 2** (DNS-only + TLS on node) over the tunnel.

`/admin` needs no lock of its own (an earlier version of this list asked for a VPN or an IP allowlist):
it is where the customers' own admins log in, each tied to one chatbot, so either would shut them out.
There is no platform-wide admin in the app; operator work is scripts run on the node. Before launch, do
fix the login-lockout race (chatbot issue #73, planned in its PR #95).

Then, in order:

1. **Chatbot repo** (`peterstorm/chatbot`, private): **image and workflow written 2026-12-23** on the
   branch `feat/container-image` (not merged). `Dockerfile` (server, migrations, operator scripts and
   `/admin` in one image), `scripts/image-smoke.sh` (runs it as below: non-root, read-only, private-CA
   TLS to PostgreSQL 16, plaintext Redis) and `image.yml`, which publishes
   `ghcr.io/peterstorm/chatbot` by digest from `main`. Its `docs/runbooks/deploy.md` lists what the
   container needs. **Blocked:** GitHub Actions refuses to start any job in that repo (failed payment
   or spending limit), so nothing is published until that is fixed. Note the open PR #70
   (`docs/scaleway-compliance`, worktree `~/dev/chatbot-scaleway-compliance` on the work Mac):
   compliance docs moved to Scaleway, from another session.
   **No production home for the widget yet:** the server serves `chatbot.js` in development only, so
   customers' sites need it hosted somewhere (`embed-snippet-hardening.md` there).
2. **`k8s/argocd-scaleway/chatbot`**: Deployment (image by digest), Service, a migration Job before
   the new code (`bun run db:migrate`: the server refuses to boot with `PENDING_MIGRATIONS`; Argo
   `PreSync` hook), `imagePullSecret` for ghcr (private package), and ksops secrets
   (`secrets.enc.yaml` + `secret-generator.yaml`, as in `argocd-homelab/cloudflared`):
   - generated: `SESSION_SECRET`, `ADMIN_SESSION_SECRET`, `EMAIL_HMAC_SECRET`,
     `APP_ENCRYPTION_KEY` (each ≥ 32 chars, not placeholders);
   - from `postgres.yaml`: `chatbot_password` → `DATABASE_URL`
     (`postgres://chatbot:<pw>@<database_host>:<database_port>/chatbot?sslmode=verify-full`;
     host/port from `terraform output` after apply; `sslmode` covers the migration Job only, and `require` would not
     verify the certificate, see TLS);
   - from Peter: `CLAUDE_API_KEY`, `RESEND_API_KEY` (+ `RESEND_FROM_EMAIL`);
   - plain env: `NODE_ENV=production`, `BASE_URL`, `ADMIN_BASE_URL` (the same origin), `CORS_ALLOWED_ORIGINS`,
     `ADMIN_CORS_ALLOWED_ORIGINS`, `CHAT_GLOBAL_DAILY_COST_HARD_LIMIT_USD` (at least the per-chatbot cap,
     100 by default), `TRUSTED_PROXY_COUNT` (count the ingress hops), `REDIS_URL=redis://redis.redis.svc:6379`,
     `TENANT_ORIGIN_ENFORCEMENT_MODE=deny_unconfigured` (see the chatbot's `docs/runbooks/onboard-tenant.md`).
     `.env.example` in the chatbot repo lists every variable; the environment in its
     `scripts/image-smoke.sh` is a complete set that boots.
   - **Probes must send `X-Forwarded-Proto: https`** and use `/health` for readiness only. Without the
     header the server answers 301, which Kubernetes counts as healthy. `terminationGracePeriodSeconds: 45`.
   - **TLS: with `NODE_ENV=production` and nothing else, the server does not boot here.** Both flags
     default to true in production, and both verify the certificate:
     - `REDIS_REQUIRE_TLS=false`. This Redis speaks plaintext. That is acceptable: the traffic stays on
       the one node and the NetworkPolicy admits only the chatbot namespace.
     - `DATABASE_REQUIRE_TLS`: leave it true and give the app Scaleway's CA. The managed instance's
       certificate is generated per instance, not signed by a public CA, and the app
       (`src/shell/db.ts`: `rejectUnauthorized: true`) ignores the URL's `sslmode`. Put
       `terraform output -raw database_ca` in a ConfigMap, mount it, and point `NODE_EXTRA_CA_CERTS` at
       it. Proven with the real image against PostgreSQL 16 with a private CA. Still to check on the real
       instance: that its certificate names the private address. If it does not, the app needs a CA
       option; do not turn verification off.
   - **Schema rights, before the first migration:** on PostgreSQL 15 and later, `ALL` on a database (what
     `scaleway_rdb_privilege` appears to give) does not allow creating tables, and Scaleway owns the
     database itself. Unless Scaleway grants more than that, migration 001 fails with
     `permission denied for schema public`. Check as `chatbot`:
     `SELECT has_schema_privilege('public', 'CREATE')`. If false, as `admin` on the `chatbot` database:
     `GRANT USAGE, CREATE ON SCHEMA public TO chatbot`. With that grant all migrations apply (tested).
   - Migration 030 runs `CREATE EXTENSION pg_trgm` as `chatbot`, who is not an admin. That works on
     stock PostgreSQL 16 with these rights; if Scaleway refuses it, create it once as `admin`.
3. **Ingress + TLS**: enable Cilium's ingress controller in `machines/scaleway/k3s.nix`. There is no
   cloud LoadBalancer on a single node: check the chart's `ingressController.hostNetwork` mode
   (Cilium 1.19.8 values) for binding 80/443 on the node, or use a NodePort/externalIPs. cert-manager
   (chart pinned by hash, as Cilium/Argo) with a Let's Encrypt ClusterIssuer, **HTTP-01** (no
   Cloudflare token on the node).
4. **DNS**: an `A` record, **proxied = false**, `<hostname>` → `terraform output server_ip`. Add the
   `cloudflare` provider to `k8s/terraform-scaleway` reading the homelab's Cloudflare token
   ephemerally (`secrets/hosts/homelab/cloudflare.yaml`), or create it by hand.
5. Bring up (below), then the chatbot's `docs/runbooks/deploy.md` verification: `/health` 200, no
   `PENDING_MIGRATIONS` / `REDIS_DURABILITY_RISK` / tenant-origin boot failures, one message through
   a widget.
6. Chatbot repo docs: update `deploy.md` ("Production target") and ADR-0012 (K3s now has its host).

## Bring-up sequence (when the chatbot side is ready)

1. Merge this PR (Argo CD deploys from `main`).
2. `cd k8s/terraform-scaleway && terraform init && terraform plan && terraform apply` — **starts
   billing**.
3. Create the backup key, then `scripts/seal-scaleway-backup.sh` (reads the database's address and CA
   from Terraform); commit and push `secrets/hosts/scaleway/backup.yaml`.
4. `scripts/install-scaleway-node.sh` — **erases the new server's disk**, installs NixOS.
5. Checks in `k8s/terraform-scaleway/README.md` ("Check").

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
