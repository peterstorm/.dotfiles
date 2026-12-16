# Handover: the chatbot on Scaleway (2026-12-16)

Moving the chatbot (`peterstorm/chatbot`) off Hetzner to Scaleway Amsterdam. This branch
(`feat/scaleway-node`) holds everything built so far. **Nothing exists on Scaleway yet**: no
`terraform apply` has run (verified 2026-12-16: 0 servers, 0 databases, 0 IPs in the project).

The detailed operator doc is `k8s/terraform-scaleway/README.md`; this file is the state and the
road ahead.

## Decisions made (with why)

| Decision | Why |
|---|---|
| Scaleway, `nl-ams` (Amsterdam) | EU company and data centre for an EU-hosting pitch to Copenhagen SMBs; closest region |
| DEV1-L (4 vCPU / 8 GB, x86_64), €31.27/mo | k3s + Cilium + Argo CD (~0.8 GiB requested) + Redis (1 GB cap) + chatbot + nix builds. Cheaper 8 GB BASIC2 types are **arm64**, which this flake's hosts and the chatbot image do not target |
| **Managed PostgreSQL** (DB-DEV-S), €12.38/mo | Only ~€10.55/mo more than CloudNativePG in-cluster; buys a database that survives the node, Scaleway-run backups (daily, 14 days, other EU region), and a simpler DPIA |
| k3s + Cilium + Argo CD, like the homelab | ADR-0012 in the chatbot repo picks K3s; same tooling as the homelab |
| Cluster bootstrap by k3s auto-deployed charts (`machines/scaleway/k3s.nix`), not Terraform | No state to keep, 6443 stays closed, a reinstall is one command. Deviation from the homelab, documented in the file |
| Redis in-cluster as an Argo CD app | Everything deploys through git |
| **Traffic: DNS-only record + TLS on the node (option 2), not a Cloudflare Tunnel** — *recommended, not yet confirmed by Peter* | A tunnel/proxy makes Cloudflare (US) decrypt every chat message, a second US subprocessor beside Anthropic. Cloudflare's EU-only decryption (Regional Services) is an Enterprise add-on, and the tunnel connector itself has no EU region |
| reclaw stays on the homelab | A prompt-injectable agent beside customer data and the ksops key is a security and DPIA problem; it also needs the vault, Claude OAuth, and memory the chatbot needs. If moved off the homelab: its own small instance |

Cost at 2026-12 list prices: **≈ €50.75/month excl. VAT** (instance 31.27, DB node 9.93, DB mgmt
1.46, DB storage 0.99, IPv4 3.65, 40 GB disk 3.45). Prices came from Scaleway's public catalog API
(`/product-catalog/v2alpha1/public-catalog/products`); a price is `units + nanos/1e9`.

## Done (on this branch, verified)

- **Terraform** `k8s/terraform-scaleway`: private network `172.16.32.0/24`, node reserved at
  `172.16.32.10` (`machines/scaleway/network.json`, read by Terraform and NixOS), flexible IP,
  security group (22/80/443/ICMP only), DEV1-L on a 40 GB SBS volume kept on destroy, managed PG 16
  with a non-admin `chatbot` user. `terraform plan`: **10 to add**. No secret in plan or state
  (ephemeral sops reads, write-only `password_wo`; checked on a saved plan).
- **NixOS** `.#scaleway` (`machines/scaleway`): disko (BIOS+UEFI), k3s via the now-shared
  `roles/k3s` (`dotfiles.k3s.nodeAddress`; the homelab's system derivation is unchanged), Cilium
  1.19.8 and Argo CD 10.10.5 pinned by hash, slimmed (no Hubble, no dex, no notifications) with memory
  requests/limits, root ApplicationSet over `k8s/argocd-scaleway/*`. Evaluates; both charts render
  with `helm template` and pass kubeconform. **Not built** (no Linux builder on the Mac).
- **Apps** `k8s/argocd-scaleway/redis`: Redis 7.4.12, AOF, `noeviction`, 1gb under a 1.5Gi limit,
  local-path volume, non-root, NetworkPolicy admitting only the `chatbot` namespace.
- **Install** `scripts/install-scaleway-node.sh`: nixos-anywhere 1.14.0, refuses unless the target is
  reachable, not already NixOS, has exactly the disk `disks.nix` formats, and the sealed age key is
  `&scaleway`. Contract test (13 runs), mutation-checked.
- **Secrets** `secrets/hosts/scaleway/`: `scw.yaml` (API key + project ID, checked against the API),
  `age-key.yaml` (node identity), `postgres-admin.yaml`, `postgres.yaml`. `.sops.yaml` rules for
  them and for `k8s/argocd-scaleway/**/*.enc.yaml` (operators + `&scaleway`).
- **Flake fix**: host configs only under `x86_64-linux`; from the Mac every host used to evaluate
  with darwin packages (homelab included).
- Tests: `tests/{install-scaleway-node,seal-scaleway-key}-contract.sh`,
  `TF_DIR=k8s/terraform-scaleway sh tests/terraform-secrets-contract.sh` (new check 7: no plain
  `password =`), `tests/terraform-secrets-mutation.sh` (41 mutants killed).

## Next: the chatbot side (not started)

Open questions for Peter first:

1. **Hostname** for the API/widget, e.g. `chat.dotslash.dev` (the `dotslash` zone is on Cloudflare,
   id in `secrets/hosts/homelab/cloudflare-ids.yaml`).
2. **Confirm option 2** (DNS-only + TLS on node) over the tunnel.
3. **How to lock `/admin`** beyond the app's own login: IP allowlist, or a VPN (WireGuard/Tailscale).

Then, in order:

1. **Chatbot repo** (`peterstorm/chatbot`, private): it has **no image and no deploy pipeline**
   (`docs/runbooks/deploy.md`: "Production target: not set up yet"). Add a Dockerfile (Bun; build
   server `bun run build`, admin static export `bun run build:admin`, widget `bun run build:widget`;
   start `bun run start`; `GET /health` probes PG and Redis) and a GitHub Actions workflow pushing
   `ghcr.io/peterstorm/chatbot` by digest. x86_64 image. Note the open PR #70
   (`docs/scaleway-compliance`, worktree `~/dev/chatbot-scaleway-compliance` on the work Mac):
   compliance docs moved to Scaleway, from another session.
2. **`k8s/argocd-scaleway/chatbot`**: Deployment (image by digest), Service, a migration Job before
   the new code (`bun run db:migrate`: the server refuses to boot with `PENDING_MIGRATIONS`; Argo
   `PreSync` hook), `imagePullSecret` for ghcr (private package), and ksops secrets
   (`secrets.enc.yaml` + `secret-generator.yaml`, as in `argocd-homelab/cloudflared`):
   - generated: `SESSION_SECRET`, `ADMIN_SESSION_SECRET`, `EMAIL_HMAC_SECRET`,
     `APP_ENCRYPTION_KEY` (each ≥ 32 chars, not placeholders);
   - from `postgres.yaml`: `chatbot_password` → `DATABASE_URL`
     (`postgres://chatbot:<pw>@<database_host>:<database_port>/chatbot?sslmode=require`;
     host/port from `terraform output` after apply);
   - from Peter: `CLAUDE_API_KEY`, `RESEND_API_KEY` (+ `RESEND_FROM_EMAIL`);
   - plain env: `NODE_ENV=production`, `BASE_URL`, `CORS_ALLOWED_ORIGINS`, `TRUSTED_PROXY_COUNT`
     (count the ingress hops), `REDIS_URL=redis://redis.redis.svc:6379`,
     `TENANT_ORIGIN_ENFORCEMENT_MODE` (see the chatbot's `docs/runbooks/onboard-tenant.md`).
     `.env.example` in the chatbot repo lists every variable.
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
3. `scripts/install-scaleway-node.sh` — **erases the new server's disk**, installs NixOS.
4. Checks in `k8s/terraform-scaleway/README.md` ("Check").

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
